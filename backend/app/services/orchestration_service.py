"""
MediFlow AI — Complete Patient Journey Orchestration Service (Prompt 7).

Manages:
1. Smart Hospital Check-In (lookup by name/MRN/phone/appointment_id, duplicate check-in prevention, corrections)
2. Intelligent Queue Management (department & doctor queues, auto tokens, position/wait estimates, Call Next,
   emergency priority rules, reassignment, duplicate active queue prevention)
3. Billing Status Management (all 8 statuses, live ledger calculations, no raw cardholder storage)
4. Laboratory & Diagnostic Report Tracking (all 6 statuses, upload metadata, strict confidentiality/no diagnosis)
5. Follow-Up Coordination (integrated directly into existing `appointments` booking engine)
6. Live Patient Portal Dashboard & Staff Command Centre Orchestration Overview

Supports SQLite (normalized tables), Supabase normalized tables (post-migration), and seamless
existing-Supabase persistence via `journey_events` + `appointments` + `notifications` + `audit_logs`
when custom tables have not yet been migrated.
"""

import json
from typing import Any, Dict, List, Optional
from fastapi import HTTPException, status

from app.database import DatabaseManager, new_id, new_uuid, safe_uuid, today_date_iso, utc_now_iso
from app.schemas.models import (
    AppointmentCreate,
    AppointmentStatusUpdate,
    BillingCreateRequest,
    BillingUpdateRequest,
    CheckInCorrectionRequest,
    CheckInCreateRequest,
    FollowUpScheduleRequest,
    LabReportCreateRequest,
    LabReportUpdateRequest,
    QueueCallNextRequest,
    QueueReassignRequest,
    QueueStatusUpdateRequest,
)
from app.services.appointment_service import AppointmentService
from app.services.audit_service import AuditService
from app.services.journey_service import JourneyService
from app.services.patient_service import PatientService

PRIORITY_RANK = {"Emergency": 0, "Urgent": 1, "Normal": 2}
ACTIVE_QUEUE_STATUSES = {"waiting", "called", "in_consultation"}


class OrchestrationService:
    _native_table_cache: Dict[str, bool] = {}

    def __init__(self, db: DatabaseManager) -> None:
        self.db = db
        self.audit = AuditService(db)
        self.journey_svc = JourneyService(db, self.audit)
        self.patient_svc = PatientService(db, self.audit)
        self.apt_svc = AppointmentService(db, self.audit, self.journey_svc)

    # --- Dual-Mode Table Helpers ---
    def _has_native_supabase_table(self, table_name: str) -> bool:
        if self.db.mode != "supabase":
            return False
        if table_name in self._native_table_cache:
            return self._native_table_cache[table_name]
        try:
            self.db.supabase.table(table_name).select("id").limit(1).execute()
            self._native_table_cache[table_name] = True
            return True
        except Exception:
            self._native_table_cache[table_name] = False
            return False

    def _sb_read_state_rows(self, state_stage: str) -> List[Dict[str, Any]]:
        rows = (
            self.db.supabase.table("journey_events")
            .select("*")
            .eq("stage", state_stage)
            .order("created_at", desc=False)
            .execute()
            .data
            or []
        )
        latest_by_id: Dict[str, Dict[str, Any]] = {}
        for r in rows:
            desc = str(r.get("event_description") or "")
            if not desc.startswith("{"):
                continue
            try:
                rec = json.loads(desc)
                rid = str(rec.get("id") or "")
                if rid:
                    latest_by_id[rid] = rec
            except Exception:
                continue
        return list(latest_by_id.values())

    def _sb_write_state_row(self, patient_id: str, state_stage: str, record: Dict[str, Any], actor_name: str) -> Dict[str, Any]:
        jrn = self.journey_svc.ensure_active_journey(patient_id, initial_stage="hospital_checkin", actor_name=actor_name)
        self.db.supabase.table("journey_events").insert(
            {
                "id": new_uuid(),
                "journey_id": jrn["id"],
                "stage": state_stage,
                "event_description": json.dumps(record),
                "event_status": "completed",
                "actor": actor_name,
            }
        ).execute()
        return record

    def _insert_notification(self, patient_id: Optional[str], notif_type: str, title: str, message: str, route: str) -> None:
        now = utc_now_iso()
        if self.db.mode == "supabase":
            self.db.supabase.table("notifications").insert(
                {
                    "id": new_uuid(),
                    "patient_id": safe_uuid(patient_id),
                    "notification_type": notif_type,
                    "title": title,
                    "message": message,
                    "delivery_status": "unread",
                    "route": route,
                }
            ).execute()
            return
        with self.db.transaction() as tx:
            tx.execute(
                """
                INSERT INTO notifications (id, patient_id, notification_type, title, message, delivery_status, route, created_at)
                VALUES (?, ?, ?, ?, ?, 'unread', ?, ?)
                """,
                (new_id("notif"), patient_id, notif_type, title, message, route, now),
            )

    def _fetch_doctors_map(self) -> Dict[str, Dict[str, Any]]:
        if self.db.mode == "supabase":
            rows = self.db.supabase.table("doctors").select("*, departments(department_name)").execute().data or []
            return {
                r["id"]: {**r, "department_name": (r.get("departments") or {}).get("department_name", "General")}
                for r in rows
            }
        with self.db.read_conn() as conn:
            rows = conn.execute(
                "SELECT d.*, dept.department_name FROM doctors d JOIN departments dept ON dept.id = d.department_id"
            ).fetchall()
            return {r["id"]: dict(r) for r in rows}

    def _fetch_departments_map(self) -> Dict[str, Dict[str, Any]]:
        if self.db.mode == "supabase":
            rows = self.db.supabase.table("departments").select("*").execute().data or []
            return {r["id"]: r for r in rows}
        with self.db.read_conn() as conn:
            rows = conn.execute("SELECT * FROM departments").fetchall()
            return {r["id"]: dict(r) for r in rows}

    def _fetch_patients_map(self) -> Dict[str, Dict[str, Any]]:
        pats = self.patient_svc.list_patients()
        return {p["id"]: p for p in pats}

    def _safe_transition(self, patient_id: str, appointment_id: Optional[str], target_stage: str, actor_id: Optional[str], actor_name: str, notes: str) -> str:
        jrn = self.journey_svc.ensure_active_journey(
            patient_id=patient_id,
            initial_stage="hospital_checkin",
            appointment_id=appointment_id,
            actor_name=actor_name,
        )
        try:
            self.journey_svc.transition_stage(
                journey_id=jrn["id"],
                target_stage=target_stage,
                actor_id=actor_id,
                actor_name=actor_name,
                notes=notes,
                allow_reschedule=True,
            )
        except HTTPException:
            # Do not fail workflow if stage already passed or is completed
            pass
        return jrn["id"]

    # --- 1. SMART HOSPITAL CHECK-IN ---
    def search_checkin_candidates(self, query: str) -> List[Dict[str, Any]]:
        q = (query or "").strip().lower()
        apts = self.apt_svc.list_appointments()
        pats = self._fetch_patients_map()
        checkins = {c["appointment_id"]: c for c in self.list_checkins()}
        out = []
        for a in apts:
            if a.get("appointment_status") in ("cancelled", "no_show", "completed"):
                continue
            pat = pats.get(a["patient_id"], {})
            hay = " ".join(
                [
                    str(a.get("id", "")),
                    str(a.get("patient_name") or pat.get("full_name", "")),
                    str(a.get("mrn") or pat.get("patient_code", "")),
                    str(pat.get("phone", "")),
                    str(a.get("doctor_name", "")),
                ]
            ).lower()
            if not q or q in hay:
                existing_chk = checkins.get(a["id"])
                out.append(
                    {
                        **a,
                        "phone": pat.get("phone", ""),
                        "already_checked_in": bool(existing_chk and existing_chk.get("checkin_status") != "Cancelled"),
                        "checkin": existing_chk,
                    }
                )
        return out

    def list_checkins(self, patient_id: Optional[str] = None) -> List[Dict[str, Any]]:
        if self.db.mode == "supabase":
            if self._has_native_supabase_table("patient_checkins"):
                q = self.db.supabase.table("patient_checkins").select("*").order("arrival_time", desc=True)
                if patient_id:
                    q = q.eq("patient_id", patient_id)
                rows = q.execute().data or []
            else:
                rows = self._sb_read_state_rows("_state_checkin")
                if patient_id:
                    rows = [r for r in rows if r.get("patient_id") == patient_id]
                rows.sort(key=lambda r: str(r.get("arrival_time", "")), reverse=True)
        else:
            with self.db.read_conn() as conn:
                sql = "SELECT * FROM patient_checkins WHERE 1=1"
                params: List[Any] = []
                if patient_id:
                    sql += " AND patient_id = ?"
                    params.append(patient_id)
                sql += " ORDER BY arrival_time DESC"
                rows = [dict(r) for r in conn.execute(sql, params).fetchall()]

        pats = self._fetch_patients_map()
        docs = self._fetch_doctors_map()
        depts = self._fetch_departments_map()
        enriched = []
        for r in rows:
            p = pats.get(r["patient_id"], {})
            d = docs.get(r["doctor_id"], {})
            dp = depts.get(r["department_id"], {})
            enriched.append(
                {
                    **r,
                    "confidential": bool(r.get("confidential", True)),
                    "patient_name": p.get("full_name", "Patient"),
                    "mrn": p.get("patient_code", ""),
                    "phone": p.get("phone", ""),
                    "doctor_name": d.get("full_name", "Physician"),
                    "room": d.get("room", "Suite 100"),
                    "department_name": dp.get("department_name", d.get("department_name", "General")),
                }
            )
        return enriched

    def create_checkin(self, payload: CheckInCreateRequest, actor_id: Optional[str], actor_name: str) -> Dict[str, Any]:
        apts = [a for a in self.apt_svc.list_appointments() if a["id"] == payload.appointment_id]
        if not apts:
            raise HTTPException(status_code=404, detail="Appointment not found.")
        apt = apts[0]
        if apt.get("appointment_status") in ("cancelled", "no_show", "completed"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Cannot check in appointment with status '{apt.get('appointment_status')}'.",
            )

        existing = [
            c for c in self.list_checkins(patient_id=apt["patient_id"])
            if c["appointment_id"] == payload.appointment_id and c.get("checkin_status") != "Cancelled"
        ]
        if existing:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Duplicate check-in prevented: patient has already checked in for this appointment.",
            )

        now = utc_now_iso()
        chk_id = new_uuid() if self.db.mode == "supabase" else new_id("chk")
        jrn_id = self._safe_transition(
            apt["patient_id"],
            apt["id"],
            "hospital_arrival",
            actor_id,
            actor_name,
            f"Arrived at hospital for {apt.get('doctor_name', 'consultation')}.",
        )
        jrn_id = self._safe_transition(
            apt["patient_id"],
            apt["id"],
            "patient_checkin",
            actor_id,
            actor_name,
            payload.notes or f"Digital check-in verified by {actor_name}.",
        )

        # Mark appointment checked_in
        self.apt_svc.update_status(
            apt["id"],
            AppointmentStatusUpdate(appointment_status="checked_in", notes=payload.notes or None),
            actor_id=actor_id,
            actor_name=actor_name,
        )

        record = {
            "id": chk_id,
            "patient_id": apt["patient_id"],
            "appointment_id": apt["id"],
            "doctor_id": apt["doctor_id"],
            "department_id": apt["department_id"],
            "journey_id": jrn_id,
            "arrival_time": now,
            "checkin_status": "Checked In",
            "verified_by_staff_id": safe_uuid(actor_id) if self.db.mode == "supabase" else actor_id,
            "verified_by_staff_name": actor_name,
            "notes": payload.notes or "",
            "created_at": now,
            "updated_at": now,
        }

        if self.db.mode == "supabase":
            if self._has_native_supabase_table("patient_checkins"):
                self.db.supabase.table("patient_checkins").insert(record).execute()
            else:
                self._sb_write_state_row(apt["patient_id"], "_state_checkin", record, actor_name)
        else:
            with self.db.transaction() as tx:
                tx.execute(
                    """
                    INSERT INTO patient_checkins (
                        id, patient_id, appointment_id, doctor_id, department_id, journey_id,
                        arrival_time, checkin_status, verified_by_staff_id, verified_by_staff_name,
                        notes, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        chk_id, record["patient_id"], record["appointment_id"], record["doctor_id"],
                        record["department_id"], jrn_id, now, "Checked In", actor_id, actor_name,
                        record["notes"], now, now,
                    ),
                )

        queue_entry = None
        if payload.auto_assign_queue:
            queue_entry = self.assign_queue(
                patient_id=apt["patient_id"],
                appointment_id=apt["id"],
                doctor_id=apt["doctor_id"],
                department_id=apt["department_id"],
                checkin_id=chk_id,
                priority_level=payload.priority_level,
                priority_reason=payload.priority_reason,
                actor_id=actor_id,
                actor_name=actor_name,
            )

        self.audit.record(
            actor_id, actor_name, "Staff", "AI Action",
            "Completed Digital Hospital Check-In", "patient_checkin", chk_id,
            {"appointment_id": apt["id"], "patient_id": apt["patient_id"], "queue_token": (queue_entry or {}).get("token_number")},
        )
        self._insert_notification(
            apt["patient_id"],
            "appointment",
            f"Checked In · {apt.get('patient_name', 'Patient')}",
            f"Checked in for {apt.get('doctor_name', 'Doctor')}. Queue Token: {(queue_entry or {}).get('token_number', 'Pending')}.",
            "/app/journey",
        )
        full_chk = [c for c in self.list_checkins(patient_id=apt["patient_id"]) if c["id"] == chk_id][0]
        return {"checkin": full_chk, "queue_entry": queue_entry}

    def correct_checkin(self, checkin_id: str, payload: CheckInCorrectionRequest, actor_id: Optional[str], actor_name: str) -> Dict[str, Any]:
        matches = [c for c in self.list_checkins() if c["id"] == checkin_id]
        if not matches:
            raise HTTPException(status_code=404, detail="Check-in record not found.")
        curr = matches[0]
        now = utc_now_iso()
        updated = {
            "id": curr["id"],
            "patient_id": curr["patient_id"],
            "appointment_id": curr["appointment_id"],
            "doctor_id": payload.doctor_id or curr["doctor_id"],
            "department_id": payload.department_id or curr["department_id"],
            "journey_id": curr.get("journey_id"),
            "arrival_time": curr["arrival_time"],
            "checkin_status": payload.checkin_status or "Corrected",
            "verified_by_staff_id": curr.get("verified_by_staff_id"),
            "verified_by_staff_name": actor_name,
            "notes": payload.notes if payload.notes is not None else curr.get("notes", ""),
            "created_at": curr.get("created_at", now),
            "updated_at": now,
        }
        if self.db.mode == "supabase":
            if self._has_native_supabase_table("patient_checkins"):
                self.db.supabase.table("patient_checkins").update(
                    {
                        "doctor_id": updated["doctor_id"],
                        "department_id": updated["department_id"],
                        "checkin_status": updated["checkin_status"],
                        "verified_by_staff_name": actor_name,
                        "notes": updated["notes"],
                    }
                ).eq("id", checkin_id).execute()
            else:
                self._sb_write_state_row(curr["patient_id"], "_state_checkin", updated, actor_name)
        else:
            with self.db.transaction() as tx:
                tx.execute(
                    """
                    UPDATE patient_checkins
                    SET doctor_id = ?, department_id = ?, checkin_status = ?, verified_by_staff_name = ?, notes = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (updated["doctor_id"], updated["department_id"], updated["checkin_status"], actor_name, updated["notes"], now, checkin_id),
                )
        self.audit.record(
            actor_id, actor_name, "Staff", "System",
            "Corrected Hospital Check-In Record", "patient_checkin", checkin_id,
            {"checkin_status": updated["checkin_status"], "doctor_id": updated["doctor_id"]},
        )
        return [c for c in self.list_checkins() if c["id"] == checkin_id][0]

    # --- 2. INTELLIGENT QUEUE MANAGEMENT ---
    def _next_token_number(self, department_name: str, queue_date: str, existing_entries: List[Dict[str, Any]]) -> str:
        prefix = "".join(ch for ch in department_name.upper() if ch.isalpha())[:3] or "MED"
        day_tokens = [e for e in existing_entries if str(e.get("queue_date", "")).startswith(queue_date) and str(e.get("token_number", "")).startswith(prefix)]
        return f"{prefix}-{len(day_tokens) + 1:03d}"

    def list_queues(self, department_id: Optional[str] = None, doctor_id: Optional[str] = None, queue_date: Optional[str] = None) -> List[Dict[str, Any]]:
        if self.db.mode == "supabase":
            if self._has_native_supabase_table("queue_entries"):
                rows = self.db.supabase.table("queue_entries").select("*").order("created_at", desc=False).execute().data or []
            else:
                rows = self._sb_read_state_rows("_state_queue")
        else:
            with self.db.read_conn() as conn:
                rows = [dict(r) for r in conn.execute("SELECT * FROM queue_entries ORDER BY created_at ASC").fetchall()]

        if department_id:
            rows = [r for r in rows if r.get("department_id") == department_id]
        if doctor_id:
            rows = [r for r in rows if r.get("doctor_id") == doctor_id]
        if queue_date:
            rows = [r for r in rows if str(r.get("queue_date", "")).startswith(queue_date)]

        pats = self._fetch_patients_map()
        docs = self._fetch_doctors_map()
        depts = self._fetch_departments_map()

        # Sort waiting entries strictly by authorized priority_level then FIFO created_at
        waiting_by_doc: Dict[str, List[Dict[str, Any]]] = {}
        for r in rows:
            if r.get("queue_status") in ("waiting", "called"):
                waiting_by_doc.setdefault(r["doctor_id"], []).append(r)
        for doc_list in waiting_by_doc.values():
            doc_list.sort(key=lambda item: (PRIORITY_RANK.get(str(item.get("priority_level", "Normal")), 2), str(item.get("created_at", ""))))

        enriched = []
        for r in rows:
            d = docs.get(r["doctor_id"], {})
            p = pats.get(r["patient_id"], {})
            dp = depts.get(r["department_id"], {})
            doc_wait = waiting_by_doc.get(r["doctor_id"], [])
            pos = None
            patients_ahead = 0
            est_wait_mins = 0
            if r.get("queue_status") in ("waiting", "called"):
                idx = next((i for i, x in enumerate(doc_wait) if x["id"] == r["id"]), 0)
                patients_ahead = idx
                pos = idx + 1
                consult_dur = int(d.get("consultation_duration") or 20)
                est_wait_mins = patients_ahead * consult_dur
            enriched.append(
                {
                    **r,
                    "confidential": bool(r.get("confidential", True)),
                    "patient_name": p.get("full_name", "Patient"),
                    "mrn": p.get("patient_code", ""),
                    "doctor_name": d.get("full_name", "Physician"),
                    "department_name": dp.get("department_name", d.get("department_name", "General")),
                    "room": r.get("assigned_room") or d.get("room", "Suite 100"),
                    "queue_position": pos,
                    "patients_ahead": patients_ahead,
                    "estimated_wait_minutes": est_wait_mins,
                    "wait_time_is_estimate": True,
                    "wait_disclaimer": "Estimated waiting time based on live queue; not a guarantee.",
                }
            )
        enriched.sort(
            key=lambda x: (
                0 if x.get("queue_status") == "in_consultation" else 1 if x.get("queue_status") in ("called", "waiting") else 2,
                PRIORITY_RANK.get(str(x.get("priority_level", "Normal")), 2),
                str(x.get("created_at", "")),
            )
        )
        return enriched

    def assign_queue(
        self,
        patient_id: str,
        appointment_id: Optional[str],
        doctor_id: str,
        department_id: Optional[str] = None,
        checkin_id: Optional[str] = None,
        priority_level: str = "Normal",
        priority_reason: str = "",
        actor_id: Optional[str] = None,
        actor_name: str = "Reception Desk",
    ) -> Dict[str, Any]:
        docs = self._fetch_doctors_map()
        doc = docs.get(doctor_id)
        if not doc:
            raise HTTPException(status_code=404, detail="Doctor not found for queue assignment.")
        dept_id = department_id or doc["department_id"]
        dept_name = doc.get("department_name", "General")
        q_date = today_date_iso()

        all_entries = self.list_queues()
        dup = [
            e for e in all_entries
            if e["patient_id"] == patient_id
            and e["doctor_id"] == doctor_id
            and str(e.get("queue_date", "")).startswith(q_date)
            and e.get("queue_status") in ACTIVE_QUEUE_STATUSES
        ]
        if dup:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Duplicate active queue entry prevented: patient already holds token {dup[0]['token_number']}.",
            )

        now = utc_now_iso()
        qid = new_uuid() if self.db.mode == "supabase" else new_id("q")
        token = self._next_token_number(dept_name, q_date, all_entries)
        record = {
            "id": qid,
            "checkin_id": checkin_id,
            "patient_id": patient_id,
            "appointment_id": appointment_id,
            "doctor_id": doctor_id,
            "department_id": dept_id,
            "token_number": token,
            "queue_date": q_date,
            "priority_level": priority_level if priority_level in PRIORITY_RANK else "Normal",
            "priority_reason": priority_reason,
            "queue_status": "waiting",
            "assigned_room": doc.get("room", "Suite 100"),
            "called_at": None,
            "consultation_started_at": None,
            "completed_at": None,
            "created_at": now,
            "updated_at": now,
        }
        if self.db.mode == "supabase":
            if self._has_native_supabase_table("queue_entries"):
                self.db.supabase.table("queue_entries").insert(record).execute()
            else:
                self._sb_write_state_row(patient_id, "_state_queue", record, actor_name)
        else:
            with self.db.transaction() as tx:
                tx.execute(
                    """
                    INSERT INTO queue_entries (
                        id, checkin_id, patient_id, appointment_id, doctor_id, department_id,
                        token_number, queue_date, priority_level, priority_reason, queue_status,
                        assigned_room, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?)
                    """,
                    (
                        qid, checkin_id, patient_id, appointment_id, doctor_id, dept_id,
                        token, q_date, record["priority_level"], priority_reason,
                        record["assigned_room"], now, now,
                    ),
                )
        self._safe_transition(patient_id, appointment_id, "queue_assignment", actor_id, actor_name, f"Assigned Queue Token {token} ({doc['full_name']}).")
        self._safe_transition(patient_id, appointment_id, "waiting_consultation", actor_id, actor_name, f"Waiting in {dept_name} queue ({token}).")
        self.audit.record(
            actor_id, actor_name, "Staff", "System",
            f"Assigned Queue Token {token}", "queue_entry", qid,
            {"doctor_id": doctor_id, "priority_level": record["priority_level"]},
        )
        return [q for q in self.list_queues(doctor_id=doctor_id, queue_date=q_date) if q["id"] == qid][0]

    def call_next_patient(self, payload: QueueCallNextRequest, actor_id: Optional[str], actor_name: str) -> Dict[str, Any]:
        q_date = payload.queue_date or today_date_iso()
        entries = self.list_queues(doctor_id=payload.doctor_id, queue_date=q_date)
        waiting = [e for e in entries if e.get("queue_status") == "waiting"]
        if not waiting:
            raise HTTPException(status_code=404, detail="No waiting patients in this doctor's queue.")
        waiting.sort(key=lambda item: (PRIORITY_RANK.get(str(item.get("priority_level", "Normal")), 2), str(item.get("created_at", ""))))
        next_entry = waiting[0]
        return self.update_queue_status(
            next_entry["id"],
            QueueStatusUpdateRequest(queue_status="called", notes=f"Called token {next_entry['token_number']} to {next_entry.get('room')}"),
            actor_id=actor_id,
            actor_name=actor_name,
        )

    def update_queue_status(self, queue_id: str, payload: QueueStatusUpdateRequest, actor_id: Optional[str], actor_name: str) -> Dict[str, Any]:
        matches = [q for q in self.list_queues() if q["id"] == queue_id]
        if not matches:
            raise HTTPException(status_code=404, detail="Queue entry not found.")
        curr = matches[0]
        now = utc_now_iso()
        st = payload.queue_status

        updated = {
            "id": curr["id"],
            "checkin_id": curr.get("checkin_id"),
            "patient_id": curr["patient_id"],
            "appointment_id": curr.get("appointment_id"),
            "doctor_id": curr["doctor_id"],
            "department_id": curr["department_id"],
            "token_number": curr["token_number"],
            "queue_date": curr["queue_date"],
            "priority_level": curr.get("priority_level", "Normal"),
            "priority_reason": curr.get("priority_reason", ""),
            "queue_status": st,
            "assigned_room": curr.get("room") or curr.get("assigned_room", ""),
            "called_at": now if st == "called" else curr.get("called_at"),
            "consultation_started_at": now if st == "in_consultation" else curr.get("consultation_started_at"),
            "completed_at": now if st == "completed" else curr.get("completed_at"),
            "created_at": curr.get("created_at", now),
            "updated_at": now,
        }
        if self.db.mode == "supabase":
            if self._has_native_supabase_table("queue_entries"):
                self.db.supabase.table("queue_entries").update(
                    {
                        "queue_status": st,
                        "called_at": updated["called_at"],
                        "consultation_started_at": updated["consultation_started_at"],
                        "completed_at": updated["completed_at"],
                    }
                ).eq("id", queue_id).execute()
            else:
                self._sb_write_state_row(curr["patient_id"], "_state_queue", updated, actor_name)
        else:
            with self.db.transaction() as tx:
                tx.execute(
                    """
                    UPDATE queue_entries
                    SET queue_status = ?, called_at = ?, consultation_started_at = ?, completed_at = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (st, updated["called_at"], updated["consultation_started_at"], updated["completed_at"], now, queue_id),
                )

        # Sync appointment + journey milestones
        if curr.get("appointment_id"):
            if st == "in_consultation":
                self.apt_svc.update_status(curr["appointment_id"], AppointmentStatusUpdate(appointment_status="in_consultation"), actor_id, actor_name)
            elif st == "completed":
                self.apt_svc.update_status(curr["appointment_id"], AppointmentStatusUpdate(appointment_status="completed"), actor_id, actor_name)
            elif st == "no_show":
                self.apt_svc.update_status(curr["appointment_id"], AppointmentStatusUpdate(appointment_status="no_show"), actor_id, actor_name)

        if st == "in_consultation":
            self._safe_transition(curr["patient_id"], curr.get("appointment_id"), "consultation_in_progress", actor_id, actor_name, payload.notes or f"Consultation started for token {curr['token_number']}.")
        elif st == "completed":
            self._safe_transition(curr["patient_id"], curr.get("appointment_id"), "consultation_completed", actor_id, actor_name, payload.notes or f"Consultation completed ({curr['token_number']}).")
        elif st == "called":
            self._insert_notification(curr["patient_id"], "appointment", f"Now Calling Token {curr['token_number']}", f"Please proceed to {updated['assigned_room']} ({curr.get('doctor_name', 'Physician')}).", "/app/journey")

        self.audit.record(
            actor_id, actor_name, "Staff", "System",
            f"Updated Queue Token {curr['token_number']} → {st}", "queue_entry", queue_id,
            {"queue_status": st, "patient_id": curr["patient_id"]},
        )
        return [q for q in self.list_queues() if q["id"] == queue_id][0]

    def reassign_queue_entry(self, queue_id: str, payload: QueueReassignRequest, actor_id: Optional[str], actor_name: str) -> Dict[str, Any]:
        matches = [q for q in self.list_queues() if q["id"] == queue_id]
        if not matches:
            raise HTTPException(status_code=404, detail="Queue entry not found.")
        curr = matches[0]
        docs = self._fetch_doctors_map()
        target_doc = docs.get(payload.target_doctor_id)
        if not target_doc:
            raise HTTPException(status_code=404, detail="Target doctor not found.")

        now = utc_now_iso()
        prio = payload.priority_level or curr.get("priority_level", "Normal")
        prio_reason = payload.priority_reason if payload.priority_reason is not None else curr.get("priority_reason", "")
        updated = {
            "id": curr["id"],
            "checkin_id": curr.get("checkin_id"),
            "patient_id": curr["patient_id"],
            "appointment_id": curr.get("appointment_id"),
            "doctor_id": target_doc["id"],
            "department_id": target_doc["department_id"],
            "token_number": curr["token_number"],
            "queue_date": curr["queue_date"],
            "priority_level": prio,
            "priority_reason": prio_reason,
            "queue_status": "waiting" if curr.get("queue_status") == "called" else curr.get("queue_status", "waiting"),
            "assigned_room": target_doc.get("room", "Suite 100"),
            "called_at": curr.get("called_at"),
            "consultation_started_at": curr.get("consultation_started_at"),
            "completed_at": curr.get("completed_at"),
            "created_at": curr.get("created_at", now),
            "updated_at": now,
        }
        if self.db.mode == "supabase":
            if self._has_native_supabase_table("queue_entries"):
                self.db.supabase.table("queue_entries").update(
                    {
                        "doctor_id": updated["doctor_id"],
                        "department_id": updated["department_id"],
                        "priority_level": prio,
                        "priority_reason": prio_reason,
                        "assigned_room": updated["assigned_room"],
                        "queue_status": updated["queue_status"],
                    }
                ).eq("id", queue_id).execute()
            else:
                self._sb_write_state_row(curr["patient_id"], "_state_queue", updated, actor_name)
        else:
            with self.db.transaction() as tx:
                tx.execute(
                    """
                    UPDATE queue_entries
                    SET doctor_id = ?, department_id = ?, priority_level = ?, priority_reason = ?, assigned_room = ?, queue_status = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (updated["doctor_id"], updated["department_id"], prio, prio_reason, updated["assigned_room"], updated["queue_status"], now, queue_id),
                )
        self.audit.record(
            actor_id, actor_name, "Staff", "System",
            f"Reassigned Queue {curr['token_number']} → {target_doc['full_name']}", "queue_entry", queue_id,
            {"priority_level": prio, "reason": prio_reason},
        )
        return [q for q in self.list_queues() if q["id"] == queue_id][0]

    # --- 3. BILLING STATUS MANAGEMENT ---
    def list_bills(self, patient_id: Optional[str] = None) -> List[Dict[str, Any]]:
        if self.db.mode == "supabase":
            if self._has_native_supabase_table("billing_records"):
                q = self.db.supabase.table("billing_records").select("*").order("created_at", desc=True)
                if patient_id:
                    q = q.eq("patient_id", patient_id)
                rows = q.execute().data or []
            else:
                rows = self._sb_read_state_rows("_state_billing")
                if patient_id:
                    rows = [r for r in rows if r.get("patient_id") == patient_id]
                rows.sort(key=lambda r: str(r.get("created_at", "")), reverse=True)
        else:
            with self.db.read_conn() as conn:
                sql = "SELECT * FROM billing_records WHERE 1=1"
                params: List[Any] = []
                if patient_id:
                    sql += " AND patient_id = ?"
                    params.append(patient_id)
                sql += " ORDER BY created_at DESC"
                rows = [dict(r) for r in conn.execute(sql, params).fetchall()]

        pats = self._fetch_patients_map()
        out = []
        for r in rows:
            p = pats.get(r["patient_id"], {})
            tot = float(r.get("total_amount") or 0)
            paid = float(r.get("amount_paid") or 0)
            out.append(
                {
                    **r,
                    "total_amount": tot,
                    "amount_paid": paid,
                    "outstanding_amount": max(round(tot - paid, 2), 0.0),
                    "patient_name": p.get("full_name", "Patient"),
                    "mrn": p.get("patient_code", ""),
                }
            )
        return out

    def create_bill(self, payload: BillingCreateRequest, actor_id: Optional[str], actor_name: str) -> Dict[str, Any]:
        self.patient_svc.get_patient_detail(payload.patient_id)
        now = utc_now_iso()
        bid = new_uuid() if self.db.mode == "supabase" else new_id("bill")
        code = f"INV-2026-{bid.split('-')[-1][:4].upper()}"
        outstanding = max(round(payload.total_amount - payload.amount_paid, 2), 0.0)
        jrn_id = self._safe_transition(payload.patient_id, payload.appointment_id, "billing", actor_id, actor_name, f"Invoice {code} ({payload.payment_status}).")
        pay_date = now if payload.payment_status in ("Paid", "Partially Paid", "Refund Completed") and payload.amount_paid > 0 else None
        record = {
            "id": bid,
            "bill_code": code,
            "patient_id": payload.patient_id,
            "appointment_id": payload.appointment_id,
            "journey_id": jrn_id,
            "total_amount": payload.total_amount,
            "amount_paid": payload.amount_paid,
            "outstanding_amount": outstanding,
            "payment_status": payload.payment_status,
            "payment_date": pay_date,
            "transaction_reference": payload.transaction_reference or "",
            "updated_by_name": actor_name,
            "notes": payload.notes or "",
            "created_at": now,
            "updated_at": now,
        }
        if self.db.mode == "supabase":
            if self._has_native_supabase_table("billing_records"):
                to_ins = {k: v for k, v in record.items() if k != "outstanding_amount"}
                self.db.supabase.table("billing_records").insert(to_ins).execute()
            else:
                self._sb_write_state_row(payload.patient_id, "_state_billing", record, actor_name)
        else:
            with self.db.transaction() as tx:
                tx.execute(
                    """
                    INSERT INTO billing_records (
                        id, bill_code, patient_id, appointment_id, journey_id, total_amount, amount_paid,
                        outstanding_amount, payment_status, payment_date, transaction_reference, updated_by_name,
                        notes, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        bid, code, payload.patient_id, payload.appointment_id, jrn_id, payload.total_amount,
                        payload.amount_paid, outstanding, payload.payment_status, pay_date,
                        record["transaction_reference"], actor_name, record["notes"], now, now,
                    ),
                )
        self.audit.record(actor_id, actor_name, "Staff", "System", f"Created Invoice {code}", "billing", bid, {"status": payload.payment_status, "total": payload.total_amount})
        return [b for b in self.list_bills(patient_id=payload.patient_id) if b["id"] == bid][0]

    def update_bill(self, bill_id: str, payload: BillingUpdateRequest, actor_id: Optional[str], actor_name: str) -> Dict[str, Any]:
        matches = [b for b in self.list_bills() if b["id"] == bill_id]
        if not matches:
            raise HTTPException(status_code=404, detail="Billing record not found.")
        curr = matches[0]
        now = utc_now_iso()
        tot = payload.total_amount if payload.total_amount is not None else float(curr["total_amount"])
        paid = payload.amount_paid if payload.amount_paid is not None else float(curr["amount_paid"])
        st = payload.payment_status or curr["payment_status"]
        outstanding = max(round(tot - paid, 2), 0.0)
        tx_ref = payload.transaction_reference if payload.transaction_reference is not None else curr.get("transaction_reference", "")
        pay_date = now if st in ("Paid", "Partially Paid", "Refund Completed") and paid > 0 else curr.get("payment_date")

        updated = {
            **{k: v for k, v in curr.items() if k not in ("patient_name", "mrn")},
            "total_amount": tot,
            "amount_paid": paid,
            "outstanding_amount": outstanding,
            "payment_status": st,
            "payment_date": pay_date,
            "transaction_reference": tx_ref,
            "updated_by_name": actor_name,
            "notes": payload.notes if payload.notes is not None else curr.get("notes", ""),
            "updated_at": now,
        }
        if self.db.mode == "supabase":
            if self._has_native_supabase_table("billing_records"):
                self.db.supabase.table("billing_records").update(
                    {
                        "total_amount": tot,
                        "amount_paid": paid,
                        "payment_status": st,
                        "payment_date": pay_date,
                        "transaction_reference": tx_ref,
                        "updated_by_name": actor_name,
                        "notes": updated["notes"],
                    }
                ).eq("id", bill_id).execute()
            else:
                self._sb_write_state_row(curr["patient_id"], "_state_billing", updated, actor_name)
        else:
            with self.db.transaction() as tx:
                tx.execute(
                    """
                    UPDATE billing_records
                    SET total_amount = ?, amount_paid = ?, outstanding_amount = ?, payment_status = ?, payment_date = ?, transaction_reference = ?, updated_by_name = ?, notes = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (tot, paid, outstanding, st, pay_date, tx_ref, actor_name, updated["notes"], now, bill_id),
                )
        self._safe_transition(curr["patient_id"], curr.get("appointment_id"), "billing", actor_id, actor_name, f"Billing {curr['bill_code']} updated to {st}.")
        self.audit.record(actor_id, actor_name, "Staff", "System", f"Updated Billing {curr['bill_code']} → {st}", "billing", bill_id, {"status": st, "paid": paid})
        return [b for b in self.list_bills() if b["id"] == bill_id][0]

    # --- 4. LABORATORY & REPORT TRACKING ---
    def list_reports(self, patient_id: Optional[str] = None) -> List[Dict[str, Any]]:
        if self.db.mode == "supabase":
            if self._has_native_supabase_table("lab_reports"):
                q = self.db.supabase.table("lab_reports").select("*").order("updated_at", desc=True)
                if patient_id:
                    q = q.eq("patient_id", patient_id)
                rows = q.execute().data or []
            else:
                rows = self._sb_read_state_rows("_state_report")
                if patient_id:
                    rows = [r for r in rows if r.get("patient_id") == patient_id]
                rows.sort(key=lambda r: str(r.get("updated_at", "")), reverse=True)
        else:
            with self.db.read_conn() as conn:
                sql = "SELECT * FROM lab_reports WHERE 1=1"
                params: List[Any] = []
                if patient_id:
                    sql += " AND patient_id = ?"
                    params.append(patient_id)
                sql += " ORDER BY updated_at DESC"
                rows = [dict(r) for r in conn.execute(sql, params).fetchall()]

        pats = self._fetch_patients_map()
        docs = self._fetch_doctors_map()
        depts = self._fetch_departments_map()
        out = []
        for r in rows:
            p = pats.get(r["patient_id"], {})
            d = docs.get(r.get("doctor_id") or "", {})
            dp = depts.get(r.get("department_id") or "", {})
            out.append(
                {
                    **r,
                    "confidential": bool(r.get("confidential", True)),
                    "patient_name": p.get("full_name", "Patient"),
                    "mrn": p.get("patient_code", ""),
                    "doctor_name": d.get("full_name", ""),
                    "department_name": dp.get("department_name", d.get("department_name", p.get("primary_department", "General"))),
                }
            )
        return out

    def create_report(self, payload: LabReportCreateRequest, actor_id: Optional[str], actor_name: str) -> Dict[str, Any]:
        self.patient_svc.get_patient_detail(payload.patient_id)
        now = utc_now_iso()
        rid = new_uuid() if self.db.mode == "supabase" else new_id("rep")
        jrn_id = self._safe_transition(payload.patient_id, None, "reports_documents", actor_id, actor_name, f"Lab report requested: {payload.test_name}.")
        record = {
            "id": rid,
            "patient_id": payload.patient_id,
            "doctor_id": payload.doctor_id,
            "department_id": payload.department_id,
            "journey_id": jrn_id,
            "test_name": payload.test_name.strip(),
            "report_status": payload.report_status,
            "document_name": payload.document_name or "",
            "storage_path": f"reports/{payload.document_name}" if payload.document_name else "",
            "confidential": True,
            "requested_at": now,
            "updated_by_name": actor_name,
            "notes": payload.notes or "",
            "created_at": now,
            "updated_at": now,
        }
        if self.db.mode == "supabase":
            if self._has_native_supabase_table("lab_reports"):
                self.db.supabase.table("lab_reports").insert(record).execute()
            else:
                self._sb_write_state_row(payload.patient_id, "_state_report", record, actor_name)
        else:
            with self.db.transaction() as tx:
                tx.execute(
                    """
                    INSERT INTO lab_reports (
                        id, patient_id, doctor_id, department_id, journey_id, test_name, report_status,
                        document_name, storage_path, confidential, requested_at, updated_by_name, notes,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
                    """,
                    (
                        rid, payload.patient_id, payload.doctor_id, payload.department_id, jrn_id,
                        record["test_name"], payload.report_status, record["document_name"],
                        record["storage_path"], now, actor_name, record["notes"], now, now,
                    ),
                )
        self.audit.record(actor_id, actor_name, "Staff", "System", f"Created Lab Report Request: {record['test_name']}", "lab_report", rid, {"status": payload.report_status})
        return [r for r in self.list_reports(patient_id=payload.patient_id) if r["id"] == rid][0]

    def update_report(self, report_id: str, payload: LabReportUpdateRequest, actor_id: Optional[str], actor_name: str) -> Dict[str, Any]:
        matches = [r for r in self.list_reports() if r["id"] == report_id]
        if not matches:
            raise HTTPException(status_code=404, detail="Lab report not found.")
        curr = matches[0]
        now = utc_now_iso()
        st = payload.report_status or curr["report_status"]
        doc_name = payload.document_name if payload.document_name is not None else curr.get("document_name", "")
        storage_path = payload.storage_path if payload.storage_path is not None else (f"reports/{doc_name}" if doc_name else curr.get("storage_path", ""))
        updated = {
            **{k: v for k, v in curr.items() if k not in ("patient_name", "mrn", "doctor_name", "department_name")},
            "report_status": st,
            "document_name": doc_name,
            "storage_path": storage_path,
            "updated_by_name": actor_name,
            "notes": payload.notes if payload.notes is not None else curr.get("notes", ""),
            "updated_at": now,
        }
        if self.db.mode == "supabase":
            if self._has_native_supabase_table("lab_reports"):
                self.db.supabase.table("lab_reports").update(
                    {
                        "report_status": st,
                        "document_name": doc_name,
                        "storage_path": storage_path,
                        "updated_by_name": actor_name,
                        "notes": updated["notes"],
                    }
                ).eq("id", report_id).execute()
            else:
                self._sb_write_state_row(curr["patient_id"], "_state_report", updated, actor_name)
        else:
            with self.db.transaction() as tx:
                tx.execute(
                    """
                    UPDATE lab_reports
                    SET report_status = ?, document_name = ?, storage_path = ?, updated_by_name = ?, notes = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (st, doc_name, storage_path, actor_name, updated["notes"], now, report_id),
                )
        if st in ("Report Ready", "Report Delivered"):
            self._insert_notification(curr["patient_id"], "system", f"Lab Report {st} · {curr['test_name']}", f"{curr['test_name']} status is now {st}.", "/app/journey")
        self._safe_transition(curr["patient_id"], None, "reports_documents", actor_id, actor_name, f"Report '{curr['test_name']}' updated to {st}.")
        self.audit.record(actor_id, actor_name, "Staff", "System", f"Updated Lab Report {curr['test_name']} → {st}", "lab_report", report_id, {"status": st, "document_name": doc_name})
        return [r for r in self.list_reports() if r["id"] == report_id][0]

    # --- 5. FOLLOW-UP COORDINATION (INTEGRATED WITH APPOINTMENTS) ---
    def list_followups(self, patient_id: Optional[str] = None) -> List[Dict[str, Any]]:
        today = today_date_iso()
        apts = self.apt_svc.list_appointments(patient_id=patient_id)
        out = []
        for a in apts:
            if str(a.get("appointment_type", "")).lower() != "follow-up":
                continue
            st = str(a.get("appointment_status") or "").lower()
            d = str(a.get("appointment_date") or "")
            if st == "completed":
                fu_cat = "Completed"
            elif st == "cancelled" or st == "no_show":
                fu_cat = "Cancelled"
            elif d < today:
                fu_cat = "Overdue"
            else:
                fu_cat = "Upcoming"
            out.append({**a, "followup_category": fu_cat})
        return out

    def schedule_followup(self, payload: FollowUpScheduleRequest, actor_id: Optional[str], actor_name: str) -> Dict[str, Any]:
        booked = self.apt_svc.book_appointment(
            AppointmentCreate(
                patient_id=payload.patient_id,
                doctor_id=payload.doctor_id,
                department_id=payload.department_id,
                appointment_date=payload.follow_up_date,
                appointment_time=payload.follow_up_time,
                appointment_type="Follow-Up",
                booking_source="Front Desk",
                notes=payload.notes,
            ),
            actor_id=actor_id,
            actor_name=actor_name,
        )
        self._safe_transition(payload.patient_id, booked["id"], "follow_up", actor_id, actor_name, f"Follow-up scheduled for {payload.follow_up_date} at {payload.follow_up_time}.")
        return [f for f in self.list_followups(patient_id=payload.patient_id) if f["id"] == booked["id"]][0]

    # --- 6. LIVE DASHBOARDS (STAFF COMMAND CENTRE & PATIENT VIEW) ---
    def get_staff_orchestration_overview(self) -> Dict[str, Any]:
        today = today_date_iso()
        journeys = self.journey_svc.list_journeys()
        apts = self.apt_svc.list_appointments()
        checkins = self.list_checkins()
        queues = self.list_queues()
        bills = self.list_bills()
        reports = self.list_reports()
        followups = self.list_followups()
        depts = self._fetch_departments_map()
        docs = self._fetch_doctors_map()

        in_hospital_stages = {"hospital_checkin", "consultation", "billing_reports"}
        in_hospital = [j for j in journeys if j.get("current_stage") in in_hospital_stages and j.get("journey_status") != "Completed"]
        completed_journeys = [j for j in journeys if j.get("journey_status") == "Completed"]
        active_journeys = [j for j in journeys if j.get("journey_status") != "Completed"]

        today_apts = [a for a in apts if a.get("appointment_date") == today and a.get("appointment_status") not in ("cancelled", "no_show")]
        checked_in_ids = {c["appointment_id"] for c in checkins if c.get("checkin_status") != "Cancelled"}
        pending_checkins = [a for a in today_apts if a["id"] not in checked_in_ids and a.get("appointment_status") in ("confirmed", "scheduled", "rescheduled")]

        active_q = [q for q in queues if q.get("queue_status") in ("waiting", "called", "in_consultation")]
        dept_queues = []
        for did, dp in depts.items():
            dq = [q for q in active_q if q.get("department_id") == did]
            dept_queues.append(
                {
                    "department_id": did,
                    "department_name": dp["department_name"],
                    "waiting_count": sum(1 for q in dq if q.get("queue_status") == "waiting"),
                    "in_consultation_count": sum(1 for q in dq if q.get("queue_status") == "in_consultation"),
                }
            )
        doc_queues = []
        for doc_id, d in docs.items():
            dq = [q for q in active_q if q.get("doctor_id") == doc_id]
            serving = next((q for q in dq if q.get("queue_status") in ("in_consultation", "called")), None)
            waiting = [q for q in dq if q.get("queue_status") == "waiting"]
            doc_queues.append(
                {
                    "doctor_id": doc_id,
                    "doctor_name": d["full_name"],
                    "department_name": d.get("department_name", "General"),
                    "room": d.get("room", "Suite 100"),
                    "serving_token": serving["token_number"] if serving else None,
                    "serving_patient": serving["patient_name"] if serving else None,
                    "waiting_count": len(waiting),
                }
            )

        return {
            "journey_overview": {
                "active_journeys": len(active_journeys),
                "in_hospital_patients": len(in_hospital),
                "completed_journeys": len(completed_journeys),
            },
            "checkin_overview": {
                "today_arrivals": len([c for c in checkins if str(c.get("arrival_time", "")).startswith(today)]),
                "pending_checkins": len(pending_checkins),
                "checked_in_patients": len([c for c in checkins if c.get("checkin_status") != "Cancelled"]),
            },
            "queue_overview": {
                "waiting_patients": sum(1 for q in queues if q.get("queue_status") == "waiting"),
                "called_patients": sum(1 for q in queues if q.get("queue_status") == "called"),
                "in_consultation": sum(1 for q in queues if q.get("queue_status") == "in_consultation"),
                "department_queues": dept_queues,
                "doctor_queues": doc_queues,
            },
            "consultations_overview": {
                "in_progress": sum(1 for a in apts if a.get("appointment_status") == "in_consultation"),
                "completed": sum(1 for a in apts if a.get("appointment_status") == "completed"),
            },
            "billing_overview": {
                "pending_bills": sum(1 for b in bills if b.get("payment_status") in ("Bill Pending", "Bill Generated", "Payment Pending", "Payment Failed")),
                "partially_paid_bills": sum(1 for b in bills if b.get("payment_status") == "Partially Paid"),
                "completed_payments": sum(1 for b in bills if b.get("payment_status") == "Paid"),
                "total_outstanding_amount": round(sum(float(b.get("outstanding_amount") or 0) for b in bills), 2),
            },
            "reports_overview": {
                "processing": sum(1 for r in reports if r.get("report_status") in ("Test Requested", "Sample Collection Pending", "Sample Collected", "Processing")),
                "ready": sum(1 for r in reports if r.get("report_status") == "Report Ready"),
                "delivered": sum(1 for r in reports if r.get("report_status") == "Report Delivered"),
            },
            "followups_overview": {
                "upcoming": sum(1 for f in followups if f.get("followup_category") == "Upcoming"),
                "overdue": sum(1 for f in followups if f.get("followup_category") == "Overdue"),
                "completed": sum(1 for f in followups if f.get("followup_category") == "Completed"),
            },
        }

    def get_patient_portal_dashboard(self, patient_id: str) -> Dict[str, Any]:
        pat = self.patient_svc.get_patient_detail(patient_id)
        apts = self.apt_svc.list_appointments(patient_id=patient_id)
        upcoming = [a for a in apts if a.get("appointment_status") not in ("cancelled", "completed", "no_show")]
        journeys = self.journey_svc.list_journeys(patient_id=patient_id)
        checkins = self.list_checkins(patient_id=patient_id)
        queues = [q for q in self.list_queues() if q.get("patient_id") == patient_id]
        active_q = next((q for q in queues if q.get("queue_status") in ACTIVE_QUEUE_STATUSES), queues[0] if queues else None)
        bills = self.list_bills(patient_id=patient_id)
        reports = self.list_reports(patient_id=patient_id)
        followups = self.list_followups(patient_id=patient_id)

        return {
            "patient": {
                "id": pat["id"],
                "full_name": pat["full_name"],
                "patient_code": pat["patient_code"],
                "preferred_language": pat.get("preferred_language"),
                "primary_department": pat.get("primary_department"),
                "verification_status": pat.get("verification_status"),
            },
            "upcoming_appointment": upcoming[0] if upcoming else None,
            "journey": journeys[0] if journeys else None,
            "checkin": checkins[0] if checkins else None,
            "queue": active_q,
            "consultation_status": (active_q or {}).get("queue_status") or ((upcoming[0] or {}).get("appointment_status") if upcoming else "none"),
            "bills": bills,
            "reports": reports,
            "followups": followups,
        }
