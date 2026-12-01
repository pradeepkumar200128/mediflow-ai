import json
from typing import Any, Dict, List, Optional
from fastapi import HTTPException

from app.database import DatabaseManager, new_id, new_uuid, safe_uuid, utc_now_iso
from app.safety.emergency_rules import SafetyEvaluation, evaluate_emergency_rules
from app.schemas.models import EscalationAcknowledge, EscalationCreate, EscalationResolve
from app.services.audit_service import AuditService


class EscalationService:
    def __init__(self, db: DatabaseManager, audit: AuditService) -> None:
        self.db = db
        self.audit = audit

    def list_escalations(self, status_filter: Optional[str] = None) -> List[Dict[str, Any]]:
        if self.db.mode == "supabase":
            q = (
                self.db.supabase.table("emergency_escalations")
                .select("*, patients(full_name, patient_code, phone, email)")
                .order("created_at", desc=True)
            )
            if status_filter:
                q = q.eq("escalation_status", status_filter)
            rows = q.execute().data or []
            flattened = []
            for r in rows:
                pat = r.get("patients") or {}
                flattened.append(
                    {
                        **r,
                        "patient_name": pat.get("full_name") or "Caller",
                        "mrn": pat.get("patient_code") or "MRN-LIVE",
                        "patient_phone": pat.get("phone") or "+1 (415) 302-7748",
                        "patient_email": pat.get("email") or "patient@example.org",
                    }
                )
            return flattened

        sql = """
            SELECT e.*, p.full_name AS patient_name, p.patient_code AS mrn,
                   p.phone AS patient_phone, p.email AS patient_email
            FROM emergency_escalations e
            LEFT JOIN patients p ON p.id = e.patient_id
            WHERE 1=1
        """
        params: List[Any] = []
        if status_filter:
            sql += " AND e.escalation_status = ?"
            params.append(status_filter)
        sql += " ORDER BY e.created_at DESC"
        with self.db.read_conn() as conn:
            rows = conn.execute(sql, params).fetchall()
            result = []
            for r in rows:
                d = dict(r)
                if isinstance(d.get("trigger_keywords"), str):
                    d["trigger_keywords"] = json.loads(d["trigger_keywords"])
                result.append(d)
            return result

    def create_escalation(
        self, payload: EscalationCreate, actor_id: Optional[str], actor_name: str
    ) -> Dict[str, Any]:
        esc_id = new_uuid() if self.db.mode == "supabase" else new_id("esc")
        now = utc_now_iso()

        if self.db.mode == "supabase":
            res = self.db.supabase.table("emergency_escalations").insert(
                {
                    "id": esc_id,
                    "patient_id": safe_uuid(payload.patient_id),
                    "conversation_id": safe_uuid(payload.conversation_id),
                    "urgency_level": payload.urgency_level,
                    "escalation_reason": payload.escalation_reason,
                    "trigger_keywords": payload.trigger_keywords,
                    "call_summary": payload.call_summary,
                    "escalation_status": "Active",
                    "department": payload.department,
                }
            ).execute()
            self.db.supabase.table("notifications").insert(
                {
                    "id": new_uuid(),
                    "patient_id": safe_uuid(payload.patient_id),
                    "notification_type": "emergency",
                    "title": f"{payload.urgency_level} Escalation · {payload.department}",
                    "message": payload.escalation_reason,
                    "delivery_status": "unread",
                    "route": "/app/escalations",
                }
            ).execute()
            self.audit.record(
                actor_id, actor_name, "Safety Engine", "Staff Handoff",
                f"Triggered {payload.urgency_level} Emergency Escalation", "escalation", esc_id,
                {"reason": payload.escalation_reason, "keywords": payload.trigger_keywords},
                status="Escalated",
            )
            return res.data[0]

        with self.db.transaction() as tx:
            tx.execute(
                """
                INSERT INTO emergency_escalations (
                    id, patient_id, conversation_id, urgency_level, escalation_reason,
                    trigger_keywords, call_summary, escalation_status, department, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?)
                """,
                (
                    esc_id,
                    payload.patient_id,
                    payload.conversation_id,
                    payload.urgency_level,
                    payload.escalation_reason,
                    json.dumps(payload.trigger_keywords),
                    payload.call_summary,
                    payload.department,
                    now,
                ),
            )
            tx.execute(
                """
                INSERT INTO notifications (id, patient_id, notification_type, title, message, delivery_status, route, created_at)
                VALUES (?, ?, 'emergency', ?, ?, 'unread', '/app/escalations', ?)
                """,
                (
                    new_id("notif"),
                    payload.patient_id,
                    f"{payload.urgency_level} Escalation · {payload.department}",
                    payload.escalation_reason,
                    now,
                ),
            )
            if payload.conversation_id:
                tx.execute(
                    "UPDATE conversations SET conversation_status = 'escalated' WHERE id = ?",
                    (payload.conversation_id,),
                )
            self.audit.record(
                actor_id, actor_name, "Safety Engine", "Staff Handoff",
                f"Triggered {payload.urgency_level} Emergency Escalation", "escalation", esc_id,
                {"reason": payload.escalation_reason, "keywords": payload.trigger_keywords},
                status="Escalated",
                conn=tx,
            )
            row = tx.execute("SELECT * FROM emergency_escalations WHERE id = ?", (esc_id,)).fetchone()
            data = dict(row)
            data["trigger_keywords"] = json.loads(data["trigger_keywords"])
            return data

    def evaluate_and_maybe_escalate(
        self, utterance: str, patient_id: Optional[str], conversation_id: Optional[str]
    ) -> Dict[str, Any]:
        evaluation: SafetyEvaluation = evaluate_emergency_rules(utterance)
        escalation_record = None
        if evaluation.is_emergency:
            escalation_record = self.create_escalation(
                EscalationCreate(
                    patient_id=patient_id,
                    conversation_id=conversation_id,
                    urgency_level=evaluation.urgency_level,  # type: ignore[arg-type]
                    escalation_reason=evaluation.escalation_reason,
                    trigger_keywords=evaluation.matched_keywords,
                    call_summary=f"Deterministic Safety Rule triggered on utterance: '{utterance}'. {evaluation.safe_directive}",
                    department=evaluation.recommended_department,
                ),
                actor_id="safety-engine",
                actor_name="Deterministic Safety Engine",
            )
        return {
            "is_emergency": evaluation.is_emergency,
            "urgency_level": evaluation.urgency_level,
            "matched_keywords": evaluation.matched_keywords,
            "escalation_reason": evaluation.escalation_reason,
            "recommended_department": evaluation.recommended_department,
            "safe_directive": evaluation.safe_directive,
            "escalation": escalation_record,
        }

    def acknowledge(
        self, escalation_id: str, payload: EscalationAcknowledge, actor_id: Optional[str], actor_name: str
    ) -> Dict[str, Any]:
        now = utc_now_iso()
        staff_name = payload.assigned_staff_name or actor_name
        staff_id = payload.assigned_staff_id or actor_id

        if self.db.mode == "supabase":
            res = (
                self.db.supabase.table("emergency_escalations")
                .update(
                    {
                        "escalation_status": "Acknowledged",
                        "assigned_staff_id": safe_uuid(staff_id),
                        "assigned_staff_name": staff_name,
                        "acknowledged_at": now,
                    }
                )
                .eq("id", escalation_id)
                .execute()
            )
            if not res.data:
                raise HTTPException(status_code=404, detail="Escalation not found")
            self.audit.record(
                actor_id, staff_name, "Staff", "Staff Handoff",
                "Acknowledged Emergency Escalation", "escalation", escalation_id,
                {"assigned_staff": staff_name},
            )
            return res.data[0]

        with self.db.transaction() as tx:
            existing = tx.execute("SELECT * FROM emergency_escalations WHERE id = ?", (escalation_id,)).fetchone()
            if not existing:
                raise HTTPException(status_code=404, detail="Escalation not found")
            tx.execute(
                """
                UPDATE emergency_escalations
                SET escalation_status = 'Acknowledged', assigned_staff_id = ?,
                    assigned_staff_name = ?, acknowledged_at = ?
                WHERE id = ?
                """,
                (staff_id, staff_name, now, escalation_id),
            )
            self.audit.record(
                actor_id, staff_name, "Staff", "Staff Handoff",
                "Acknowledged Emergency Escalation", "escalation", escalation_id,
                {"assigned_staff": staff_name},
                conn=tx,
            )
            row = tx.execute("SELECT * FROM emergency_escalations WHERE id = ?", (escalation_id,)).fetchone()
            data = dict(row)
            data["trigger_keywords"] = json.loads(data["trigger_keywords"])
            return data

    def resolve(
        self, escalation_id: str, payload: EscalationResolve, actor_id: Optional[str], actor_name: str
    ) -> Dict[str, Any]:
        now = utc_now_iso()
        if self.db.mode == "supabase":
            res = (
                self.db.supabase.table("emergency_escalations")
                .update(
                    {
                        "escalation_status": "Resolved",
                        "resolution_notes": payload.resolution_notes,
                        "resolved_at": now,
                    }
                )
                .eq("id", escalation_id)
                .execute()
            )
            if not res.data:
                raise HTTPException(status_code=404, detail="Escalation not found")
            self.audit.record(
                actor_id, actor_name, "Staff", "Staff Handoff",
                "Resolved Emergency Escalation", "escalation", escalation_id,
                {"resolution_notes": payload.resolution_notes},
            )
            return res.data[0]

        with self.db.transaction() as tx:
            existing = tx.execute("SELECT * FROM emergency_escalations WHERE id = ?", (escalation_id,)).fetchone()
            if not existing:
                raise HTTPException(status_code=404, detail="Escalation not found")
            tx.execute(
                """
                UPDATE emergency_escalations
                SET escalation_status = 'Resolved', resolution_notes = ?, resolved_at = ?
                WHERE id = ?
                """,
                (payload.resolution_notes, now, escalation_id),
            )
            self.audit.record(
                actor_id, actor_name, "Staff", "Staff Handoff",
                "Resolved Emergency Escalation", "escalation", escalation_id,
                {"resolution_notes": payload.resolution_notes},
                conn=tx,
            )
            row = tx.execute("SELECT * FROM emergency_escalations WHERE id = ?", (escalation_id,)).fetchone()
            data = dict(row)
            data["trigger_keywords"] = json.loads(data["trigger_keywords"])
            return data
