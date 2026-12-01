"""
Persistent Patient Journey State Machine.

Supports 10 clinical stages:
first_contact -> registration -> verification -> appointment_booking ->
pre_visit -> hospital_checkin -> consultation -> billing_reports ->
post_visit_followup -> completed

Supports realistic workflow variations:
- Returning verified patients may skip 'registration' (first_contact -> verification)
- Rescheduling can return from pre_visit/hospital_checkin -> appointment_booking
- Emergency or incomplete registration recovery can resume from active stage
- Invalid jumps (e.g., first_contact -> billing_reports or completed -> consultation) are rejected
"""

from typing import Any, Dict, List, Optional, Set
from fastapi import HTTPException, status

from app.database import DatabaseManager, new_id, new_uuid, utc_now_iso
from app.services.audit_service import AuditService

JOURNEY_STAGE_ORDER: List[str] = [
    "first_contact",
    "registration",
    "verification",
    "appointment_booking",
    "pre_visit",
    "hospital_checkin",
    "consultation",
    "billing_reports",
    "post_visit_followup",
    "completed",
]

# Prompt 7: 12-stage fine-grained operational journey mapped safely onto the 10 macro stages
ADVANCED_STAGE_DEFS: List[Dict[str, Any]] = [
    {"id": "appointment_confirmed", "order": 1, "label": "Appointment Confirmed", "macro": "appointment_booking"},
    {"id": "pre_visit_preparation", "order": 2, "label": "Pre-Visit Preparation", "macro": "pre_visit"},
    {"id": "hospital_arrival", "order": 3, "label": "Hospital Arrival", "macro": "hospital_checkin"},
    {"id": "patient_checkin", "order": 4, "label": "Patient Check-In", "macro": "hospital_checkin"},
    {"id": "queue_assignment", "order": 5, "label": "Queue Assignment", "macro": "hospital_checkin"},
    {"id": "waiting_consultation", "order": 6, "label": "Waiting for Consultation", "macro": "hospital_checkin"},
    {"id": "consultation_in_progress", "order": 7, "label": "Consultation In Progress", "macro": "consultation"},
    {"id": "consultation_completed", "order": 8, "label": "Consultation Completed", "macro": "consultation"},
    {"id": "billing", "order": 9, "label": "Billing", "macro": "billing_reports"},
    {"id": "reports_documents", "order": 10, "label": "Reports and Documents", "macro": "billing_reports"},
    {"id": "follow_up", "order": 11, "label": "Follow-Up", "macro": "post_visit_followup"},
    {"id": "journey_completed", "order": 12, "label": "Journey Completed", "macro": "completed"},
]

ADVANCED_STAGE_TO_MACRO: Dict[str, str] = {s["id"]: s["macro"] for s in ADVANCED_STAGE_DEFS}
MACRO_DEFAULT_ADVANCED: Dict[str, str] = {
    "first_contact": "appointment_confirmed",
    "registration": "appointment_confirmed",
    "verification": "appointment_confirmed",
    "appointment_booking": "appointment_confirmed",
    "pre_visit": "pre_visit_preparation",
    "hospital_checkin": "patient_checkin",
    "consultation": "consultation_in_progress",
    "billing_reports": "billing",
    "post_visit_followup": "follow_up",
    "completed": "journey_completed",
}
ALL_VALID_STAGES: Set[str] = set(JOURNEY_STAGE_ORDER) | set(ADVANCED_STAGE_TO_MACRO.keys())

ALLOWED_TRANSITIONS: Dict[str, Set[str]] = {
    "first_contact": {"registration", "verification", "appointment_booking"},
    "registration": {"verification", "appointment_booking"},
    "verification": {"appointment_booking", "pre_visit", "hospital_checkin"},
    "appointment_booking": {"pre_visit", "hospital_checkin", "appointment_booking"},
    "pre_visit": {"hospital_checkin", "appointment_booking"},
    "hospital_checkin": {"consultation", "appointment_booking"},
    "consultation": {"billing_reports", "post_visit_followup", "completed"},
    "billing_reports": {"post_visit_followup", "completed"},
    "post_visit_followup": {"completed", "appointment_booking"},
    "completed": set(),
}


def enrich_journey_with_12_stages(journey: Dict[str, Any]) -> Dict[str, Any]:
    """Attach the 12-stage orchestration timeline, history, previous/next stage & visible progress."""
    raw_events = journey.get("events") or []
    visible_events = [e for e in raw_events if not str(e.get("stage", "")).startswith("_state_")]
    adv_ids = {s["id"] for s in ADVANCED_STAGE_DEFS}

    # Determine the latest recorded 12-stage slug (or derive from macro stage)
    current_macro = str(journey.get("current_stage") or "appointment_booking")
    latest_adv = MACRO_DEFAULT_ADVANCED.get(current_macro, "appointment_confirmed")
    for ev in reversed(visible_events):
        st = str(ev.get("stage") or "")
        if st in adv_ids:
            latest_adv = st
            break

    order_map = {s["id"]: s["order"] for s in ADVANCED_STAGE_DEFS}
    current_order = order_map.get(latest_adv, 1)
    is_completed = current_macro == "completed" or latest_adv == "journey_completed"

    stages_12 = []
    for s in ADVANCED_STAGE_DEFS:
        sid = s["id"]
        matched = [e for e in visible_events if e.get("stage") == sid or e.get("stage") == s["macro"]]
        last_evt = matched[-1] if matched else None
        first_evt = matched[0] if matched else None
        if is_completed or s["order"] < current_order:
            st_status = "completed"
        elif s["order"] == current_order:
            st_status = "escalated" if journey.get("journey_status") == "Escalated" else "active"
        else:
            st_status = "pending"
        stages_12.append(
            {
                "id": sid,
                "order": s["order"],
                "label": s["label"],
                "status": st_status,
                "started_at": first_evt.get("created_at") if first_evt else None,
                "completed_at": last_evt.get("created_at") if st_status == "completed" and last_evt else None,
                "responsible_staff": (last_evt or {}).get("actor") or "MediFlow Orchestrator",
                "notes": (last_evt or {}).get("event_description") or "",
                "patient_visible_progress": f"{s['label']} ({st_status.replace('_', ' ').title()})",
            }
        )

    prev_stage = ADVANCED_STAGE_DEFS[current_order - 2]["label"] if current_order > 1 else None
    next_stage = ADVANCED_STAGE_DEFS[current_order]["label"] if current_order < len(ADVANCED_STAGE_DEFS) else None

    return {
        **journey,
        "events": visible_events,
        "detailed_stage": latest_adv,
        "detailed_stage_label": ADVANCED_STAGE_DEFS[current_order - 1]["label"],
        "detailed_stage_order": current_order,
        "previous_stage": prev_stage,
        "next_stage": next_stage,
        "stages_12": stages_12,
        "status_history": [
            {
                "id": e.get("id"),
                "stage": e.get("stage"),
                "status": e.get("event_status"),
                "description": e.get("event_description"),
                "responsible_staff": e.get("actor"),
                "timestamp": e.get("created_at"),
            }
            for e in visible_events
        ],
    }


class JourneyService:
    def __init__(self, db: DatabaseManager, audit: AuditService) -> None:
        self.db = db
        self.audit = audit

    def _flatten_supabase_journey(self, row: Dict[str, Any]) -> Dict[str, Any]:
        pat = row.get("patients") or {}
        events = sorted(row.get("journey_events") or [], key=lambda e: e.get("created_at", ""))
        return enrich_journey_with_12_stages(
            {
                **row,
                "patient_name": pat.get("full_name", "Patient"),
                "mrn": pat.get("patient_code", ""),
                "department": pat.get("primary_department", "General"),
                "events": events,
            }
        )

    def list_journeys(self, patient_id: Optional[str] = None) -> List[Dict[str, Any]]:
        if self.db.mode == "supabase":
            q = self.db.supabase.table("patient_journeys").select("*, patients(full_name, patient_code, primary_department), journey_events(*)").order("updated_at", desc=True)
            if patient_id:
                q = q.eq("patient_id", patient_id)
            rows = q.execute().data or []
            return [self._flatten_supabase_journey(r) for r in rows]

        with self.db.read_conn() as conn:
            sql = """
                SELECT j.*, p.full_name AS patient_name, p.patient_code AS mrn, p.primary_department AS department
                FROM patient_journeys j
                JOIN patients p ON p.id = j.patient_id
                WHERE 1=1
            """
            params: List[Any] = []
            if patient_id:
                sql += " AND j.patient_id = ?"
                params.append(patient_id)
            sql += " ORDER BY j.updated_at DESC"
            journeys = [dict(r) for r in conn.execute(sql, params).fetchall()]
            for j in journeys:
                events = conn.execute(
                    "SELECT * FROM journey_events WHERE journey_id = ? ORDER BY created_at ASC",
                    (j["id"],),
                ).fetchall()
                j["events"] = [dict(e) for e in events]
            return [enrich_journey_with_12_stages(j) for j in journeys]

    def get_journey(self, journey_id: str) -> Dict[str, Any]:
        if self.db.mode == "supabase":
            res = self.db.supabase.table("patient_journeys").select("*, patients(full_name, patient_code, primary_department), journey_events(*)").eq("id", journey_id).single().execute()
            if not res.data:
                raise HTTPException(status_code=404, detail="Patient journey not found")
            return self._flatten_supabase_journey(res.data)

        with self.db.read_conn() as conn:
            row = conn.execute(
                """
                SELECT j.*, p.full_name AS patient_name, p.patient_code AS mrn, p.primary_department AS department
                FROM patient_journeys j
                JOIN patients p ON p.id = j.patient_id
                WHERE j.id = ?
                """,
                (journey_id,),
            ).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Patient journey not found")
            data = dict(row)
            events = conn.execute(
                "SELECT * FROM journey_events WHERE journey_id = ? ORDER BY created_at ASC",
                (journey_id,),
            ).fetchall()
            data["events"] = [dict(e) for e in events]
            return enrich_journey_with_12_stages(data)

    def ensure_active_journey(
        self,
        patient_id: str,
        initial_stage: str = "first_contact",
        appointment_id: Optional[str] = None,
        actor_name: str = "System",
        conn: Any = None,
    ) -> Dict[str, Any]:
        now = utc_now_iso()
        macro_stage = ADVANCED_STAGE_TO_MACRO.get(initial_stage, initial_stage)
        if self.db.mode == "supabase":
            existing = (
                self.db.supabase.table("patient_journeys")
                .select("*")
                .eq("patient_id", patient_id)
                .neq("journey_status", "Completed")
                .order("created_at", desc=True)
                .limit(1)
                .execute()
            )
            if existing.data:
                return self.get_journey(existing.data[0]["id"])
            j_id = new_uuid()
            self.db.supabase.table("patient_journeys").insert(
                {
                    "id": j_id,
                    "patient_id": patient_id,
                    "appointment_id": appointment_id,
                    "current_stage": macro_stage,
                    "journey_status": "On Track",
                }
            ).execute()
            self.db.supabase.table("journey_events").insert(
                {
                    "id": new_uuid(),
                    "journey_id": j_id,
                    "stage": initial_stage,
                    "event_description": f"Journey initialized at {initial_stage}",
                    "event_status": "completed",
                    "actor": actor_name,
                }
            ).execute()
            return self.get_journey(j_id)

        def _work(tx: Any) -> Dict[str, Any]:
            existing = tx.execute(
                "SELECT * FROM patient_journeys WHERE patient_id = ? AND journey_status != 'Completed' ORDER BY created_at DESC LIMIT 1",
                (patient_id,),
            ).fetchone()
            if existing:
                row = dict(existing)
                events = tx.execute(
                    "SELECT * FROM journey_events WHERE journey_id = ? ORDER BY created_at ASC",
                    (row["id"],),
                ).fetchall()
                row["events"] = [dict(e) for e in events]
                return enrich_journey_with_12_stages(row)

            j_id = new_id("jrn")
            tx.execute(
                """
                INSERT INTO patient_journeys (id, patient_id, appointment_id, current_stage, journey_status, created_at, updated_at)
                VALUES (?, ?, ?, ?, 'On Track', ?, ?)
                """,
                (j_id, patient_id, appointment_id, macro_stage, now, now),
            )
            tx.execute(
                """
                INSERT INTO journey_events (id, journey_id, stage, event_description, event_status, actor, created_at)
                VALUES (?, ?, ?, ?, 'completed', ?, ?)
                """,
                (new_id("je"), j_id, initial_stage, f"Journey initialized at {initial_stage}", actor_name, now),
            )
            row = dict(tx.execute("SELECT * FROM patient_journeys WHERE id = ?", (j_id,)).fetchone())
            events = tx.execute(
                "SELECT * FROM journey_events WHERE journey_id = ? ORDER BY created_at ASC",
                (j_id,),
            ).fetchall()
            row["events"] = [dict(e) for e in events]
            return enrich_journey_with_12_stages(row)

        if conn is not None:
            return _work(conn)
        with self.db.transaction() as tx:
            return _work(tx)

    def transition_stage(
        self,
        journey_id: str,
        target_stage: str,
        actor_id: Optional[str],
        actor_name: str,
        notes: Optional[str] = None,
        allow_reschedule: bool = False,
    ) -> Dict[str, Any]:
        if target_stage not in ALL_VALID_STAGES:
            raise HTTPException(status_code=400, detail=f"Invalid stage: {target_stage}")

        current = self.get_journey(journey_id)
        curr_stage = current["current_stage"]
        macro_target = ADVANCED_STAGE_TO_MACRO.get(target_stage, target_stage)

        allowed = set(ALLOWED_TRANSITIONS.get(curr_stage, set()))
        if allow_reschedule and curr_stage != "completed":
            allowed.add("appointment_booking")
        # Allow multi-step clinical progression for staff orchestration when macro target is explicitly chosen from Prompt 7 controls
        if target_stage in ADVANCED_STAGE_TO_MACRO and curr_stage != "completed":
            allowed.add(macro_target)
        # Allow staying within the same macro stage when advancing through 12 fine-grained sub-stages
        allowed.add(curr_stage)

        if macro_target not in allowed:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid journey transition from '{curr_stage}' to '{target_stage}'.",
            )

        new_status = "Completed" if macro_target == "completed" else "On Track"
        now = utc_now_iso()
        desc = notes or f"Progressed from {current.get('detailed_stage', curr_stage)} to {target_stage}"

        if self.db.mode == "supabase":
            self.db.supabase.table("patient_journeys").update(
                {"current_stage": macro_target, "journey_status": new_status}
            ).eq("id", journey_id).execute()
            self.db.supabase.table("journey_events").insert(
                {
                    "id": new_uuid(),
                    "journey_id": journey_id,
                    "stage": target_stage,
                    "event_description": desc,
                    "event_status": "completed" if macro_target == "completed" else "active",
                    "actor": actor_name,
                }
            ).execute()
            self.audit.record(
                actor_id, actor_name, "Staff", "System",
                f"Transitioned Journey → {target_stage}", "patient_journey", journey_id,
                {"from": current.get("detailed_stage", curr_stage), "to": target_stage, "notes": desc},
            )
            return self.get_journey(journey_id)

        with self.db.transaction() as tx:
            tx.execute(
                "UPDATE patient_journeys SET current_stage = ?, journey_status = ?, updated_at = ? WHERE id = ?",
                (macro_target, new_status, now, journey_id),
            )
            tx.execute(
                """
                INSERT INTO journey_events (id, journey_id, stage, event_description, event_status, actor, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    new_id("je"),
                    journey_id,
                    target_stage,
                    desc,
                    "completed" if macro_target == "completed" else "active",
                    actor_name,
                    now,
                ),
            )
            self.audit.record(
                actor_id, actor_name, "Staff", "System",
                f"Transitioned Journey → {target_stage}", "patient_journey", journey_id,
                {"from": current.get("detailed_stage", curr_stage), "to": target_stage, "notes": desc},
                conn=tx,
            )
        return self.get_journey(journey_id)
