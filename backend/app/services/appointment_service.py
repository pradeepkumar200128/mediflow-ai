import re
import sqlite3
from typing import Any, Dict, List, Optional
from fastapi import HTTPException, status

from app.database import DatabaseManager, new_id, safe_uuid, utc_now_iso
from app.schemas.models import AppointmentCreate, AppointmentReschedule, AppointmentStatusUpdate
from app.services.audit_service import AuditService
from app.services.journey_service import JourneyService

STANDARD_SLOTS = [
    "09:00 AM", "09:30 AM", "10:00 AM", "10:30 AM", "11:00 AM", "11:30 AM",
    "01:00 PM", "01:30 PM", "02:00 PM", "02:30 PM", "03:00 PM", "03:30 PM", "04:00 PM",
]


def _parse_hhmm_ampm(raw: str) -> Optional[int]:
    m = re.match(r"^\s*(\d{1,2}):(\d{2})\s*([AP]M)\s*$", raw.strip(), re.IGNORECASE)
    if not m:
        return None
    hh = int(m.group(1))
    mm = int(m.group(2))
    ampm = m.group(3).upper()
    if hh == 12:
        hh = 0
    if ampm == "PM":
        hh += 12
    return hh * 60 + mm


def _format_minutes_ampm(total_minutes: int) -> str:
    hh24 = (total_minutes // 60) % 24
    mm = total_minutes % 60
    ampm = "AM" if hh24 < 12 else "PM"
    hh12 = hh24 % 12
    if hh12 == 0:
        hh12 = 12
    return f"{hh12:02d}:{mm:02d} {ampm}"


def slots_for_doctor(schedule_summary: Optional[str], duration_minutes: int = 30) -> List[str]:
    """Generate real appointment slots matching a doctor's shift schedule (including evening/night slots up to 08:00 PM)."""
    matches = re.findall(r"\d{1,2}:\d{2}\s*[AP]M", str(schedule_summary or ""), re.IGNORECASE)
    if len(matches) < 2:
        return list(STANDARD_SLOTS)

    start_min = _parse_hhmm_ampm(matches[0])
    end_min = _parse_hhmm_ampm(matches[1])
    if start_min is None or end_min is None or end_min <= start_min:
        return list(STANDARD_SLOTS)

    step = int(duration_minutes or 30)
    if step not in (15, 20, 30, 45, 60):
        step = 30

    # Evening/night shifts ending at or after 06:00 PM allow booking right up to 08:00 PM inclusive
    last_slot_min = min(end_min, 20 * 60) if end_min >= 18 * 60 else (end_min - step)
    skip_lunch = start_min <= 10 * 60 and end_min >= 16 * 60

    slots: List[str] = []
    cur = start_min
    while cur <= last_slot_min:
        if skip_lunch and (12 * 60 + 30) <= cur < (13 * 60):
            cur += step
            continue
        slots.append(_format_minutes_ampm(cur))
        cur += step
    return slots or list(STANDARD_SLOTS)


class AppointmentService:
    def __init__(
        self, db: DatabaseManager, audit: AuditService, journey_service: JourneyService
    ) -> None:
        self.db = db
        self.audit = audit
        self.journey_service = journey_service

    def list_appointments(
        self,
        appointment_date: Optional[str] = None,
        department_id: Optional[str] = None,
        doctor_id: Optional[str] = None,
        patient_id: Optional[str] = None,
        appointment_status: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        if self.db.mode == "supabase":
            q = (
                self.db.supabase.table("appointments")
                .select("*, patients(full_name, patient_code), doctors(full_name, room), departments(department_name)")
                .order("appointment_date", desc=False)
            )
            if appointment_date:
                q = q.eq("appointment_date", appointment_date)
            if department_id:
                q = q.eq("department_id", department_id)
            if doctor_id:
                q = q.eq("doctor_id", doctor_id)
            if patient_id:
                q = q.eq("patient_id", patient_id)
            if appointment_status:
                q = q.eq("appointment_status", appointment_status)
            rows = q.execute().data or []
            flattened = []
            for r in rows:
                pat = r.get("patients") or {}
                doc = r.get("doctors") or {}
                dept = r.get("departments") or {}
                flattened.append(
                    {
                        **r,
                        "patient_name": pat.get("full_name", "Patient"),
                        "mrn": pat.get("patient_code", ""),
                        "doctor_name": doc.get("full_name", "Physician"),
                        "room": doc.get("room", "Suite 100"),
                        "department": dept.get("department_name", "General"),
                    }
                )
            return flattened

        sql = """
            SELECT a.*, p.full_name AS patient_name, p.patient_code AS mrn,
                   d.full_name AS doctor_name, d.room AS room, dept.department_name AS department
            FROM appointments a
            JOIN patients p ON p.id = a.patient_id
            JOIN doctors d ON d.id = a.doctor_id
            JOIN departments dept ON dept.id = a.department_id
            WHERE 1=1
        """
        params: List[Any] = []
        if appointment_date:
            sql += " AND a.appointment_date = ?"
            params.append(appointment_date)
        if department_id:
            sql += " AND a.department_id = ?"
            params.append(department_id)
        if doctor_id:
            sql += " AND a.doctor_id = ?"
            params.append(doctor_id)
        if patient_id:
            sql += " AND a.patient_id = ?"
            params.append(patient_id)
        if appointment_status:
            sql += " AND a.appointment_status = ?"
            params.append(appointment_status)
        sql += " ORDER BY a.appointment_date ASC, a.appointment_time ASC"

        with self.db.read_conn() as conn:
            return [dict(r) for r in conn.execute(sql, params).fetchall()]

    def get_doctor_availability(self, doctor_id: str, appointment_date: str) -> Dict[str, Any]:
        if self.db.mode == "supabase":
            doc = self.db.supabase.table("doctors").select("*").eq("id", doctor_id).single().execute().data
            if not doc:
                raise HTTPException(status_code=404, detail="Doctor not found")
            booked_rows = (
                self.db.supabase.table("appointments")
                .select("appointment_time")
                .eq("doctor_id", doctor_id)
                .eq("appointment_date", appointment_date)
                .not_.in_("appointment_status", ["cancelled", "no_show"])
                .execute()
                .data
                or []
            )
            booked = {r["appointment_time"] for r in booked_rows}
            doc_slots = slots_for_doctor(doc.get("schedule_summary"), doc.get("consultation_duration", 30))
            available = [s for s in doc_slots if s not in booked]
            return {
                "doctor_id": doctor_id,
                "doctor_name": doc["full_name"],
                "schedule_summary": doc.get("schedule_summary"),
                "date": appointment_date,
                "booked_slots": sorted(booked),
                "available_slots": available,
                "daily_capacity": doc["daily_capacity"],
            }

        with self.db.read_conn() as conn:
            doc = conn.execute("SELECT * FROM doctors WHERE id = ?", (doctor_id,)).fetchone()
            if not doc:
                raise HTTPException(status_code=404, detail="Doctor not found")
            rows = conn.execute(
                """
                SELECT appointment_time FROM appointments
                WHERE doctor_id = ? AND appointment_date = ?
                  AND appointment_status NOT IN ('cancelled', 'no_show')
                """,
                (doctor_id, appointment_date),
            ).fetchall()
            booked = {r["appointment_time"] for r in rows}
            doc_slots = slots_for_doctor(doc["schedule_summary"], doc["consultation_duration"])
            available = [s for s in doc_slots if s not in booked]
            return {
                "doctor_id": doctor_id,
                "doctor_name": doc["full_name"],
                "schedule_summary": doc["schedule_summary"],
                "date": appointment_date,
                "booked_slots": sorted(booked),
                "available_slots": available,
                "daily_capacity": doc["daily_capacity"],
            }

    def book_appointment(
        self, payload: AppointmentCreate, actor_id: Optional[str], actor_name: str
    ) -> Dict[str, Any]:
        """
        Transaction-safe appointment booking workflow:
        1. Validate doctor & patient & prevent double-booking
        2. Save appointment
        3. Create or update patient journey
        4. Record journey event
        5. Create confirmation notification
        6. Write audit record
        """
        if self.db.mode == "supabase":
            doc = self.db.supabase.table("doctors").select("department_id").eq("id", payload.doctor_id).single().execute().data
            if not doc:
                raise HTTPException(status_code=404, detail="Doctor not found")
            dept_id = payload.department_id or doc["department_id"]
            try:
                res = self.db.supabase.rpc(
                    "book_appointment_transactional",
                    {
                        "p_patient_id": payload.patient_id,
                        "p_doctor_id": payload.doctor_id,
                        "p_department_id": dept_id,
                        "p_appointment_date": payload.appointment_date,
                        "p_appointment_time": payload.appointment_time,
                        "p_appointment_type": payload.appointment_type,
                        "p_booking_source": payload.booking_source,
                        "p_notes": payload.notes,
                        "p_actor_id": safe_uuid(actor_id),
                        "p_actor_name": actor_name,
                    },
                ).execute()
                apt_id = res.data["appointment_id"]
                return self.db.supabase.table("appointments").select("*").eq("id", apt_id).single().execute().data
            except Exception as exc:
                if "DOUBLE_BOOKING_CONFLICT" in str(exc) or "uq_doctor_active_slot" in str(exc):
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=f"Doctor is already booked for {payload.appointment_time} on {payload.appointment_date}.",
                    ) from exc
                raise

        now = utc_now_iso()
        apt_id = new_id("apt")
        try:
            with self.db.transaction() as tx:
                patient = tx.execute("SELECT * FROM patients WHERE id = ?", (payload.patient_id,)).fetchone()
                if not patient:
                    raise HTTPException(status_code=404, detail="Patient not found")
                doctor = tx.execute("SELECT * FROM doctors WHERE id = ?", (payload.doctor_id,)).fetchone()
                if not doctor:
                    raise HTTPException(status_code=404, detail="Doctor not found")

                dept_id = payload.department_id or doctor["department_id"]

                # Explicit conflict check before insert
                conflict = tx.execute(
                    """
                    SELECT id FROM appointments
                    WHERE doctor_id = ? AND appointment_date = ? AND appointment_time = ?
                      AND appointment_status NOT IN ('cancelled', 'no_show')
                    """,
                    (payload.doctor_id, payload.appointment_date, payload.appointment_time),
                ).fetchone()
                if conflict:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=f"{doctor['full_name']} already has an active booking at {payload.appointment_time} on {payload.appointment_date}.",
                    )

                tx.execute(
                    """
                    INSERT INTO appointments (
                        id, patient_id, doctor_id, department_id, appointment_date, appointment_time,
                        appointment_type, appointment_status, booking_source, notes, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?)
                    """,
                    (
                        apt_id,
                        payload.patient_id,
                        payload.doctor_id,
                        dept_id,
                        payload.appointment_date,
                        payload.appointment_time,
                        payload.appointment_type,
                        payload.booking_source,
                        payload.notes,
                        now,
                        now,
                    ),
                )

                journey = self.journey_service.ensure_active_journey(
                    payload.patient_id,
                    initial_stage="appointment_booking",
                    appointment_id=apt_id,
                    actor_name=actor_name,
                    conn=tx,
                )
                tx.execute(
                    """
                    UPDATE patient_journeys
                    SET appointment_id = ?, current_stage = 'appointment_booking', journey_status = 'On Track', updated_at = ?
                    WHERE id = ?
                    """,
                    (apt_id, now, journey["id"]),
                )
                tx.execute(
                    """
                    INSERT INTO journey_events (id, journey_id, stage, event_description, event_status, actor, created_at)
                    VALUES (?, ?, 'appointment_booking', ?, 'completed', ?, ?)
                    """,
                    (
                        new_id("je"),
                        journey["id"],
                        f"Booked {payload.appointment_type} with {doctor['full_name']} on {payload.appointment_date} at {payload.appointment_time}",
                        actor_name,
                        now,
                    ),
                )

                tx.execute(
                    """
                    INSERT INTO notifications (id, patient_id, notification_type, title, message, delivery_status, route, created_at)
                    VALUES (?, ?, 'appointment', ?, ?, 'unread', '/app/appointments', ?)
                    """,
                    (
                        new_id("notif"),
                        payload.patient_id,
                        f"Appointment Confirmed · {patient['full_name']}",
                        f"{patient['full_name']} scheduled with {doctor['full_name']} on {payload.appointment_date} at {payload.appointment_time}.",
                        now,
                    ),
                )

                self.audit.record(
                    actor_id,
                    actor_name,
                    "AI Receptionist" if payload.booking_source == "MediFlow Voice AI" else "Staff",
                    "Appointment Change",
                    "Booked Outpatient Appointment",
                    "appointment",
                    apt_id,
                    {
                        "patient_id": payload.patient_id,
                        "doctor_id": payload.doctor_id,
                        "date": payload.appointment_date,
                        "time": payload.appointment_time,
                        "journey_id": journey["id"],
                    },
                    conn=tx,
                )

                created = tx.execute(
                    """
                    SELECT a.*, p.full_name AS patient_name, p.patient_code AS mrn,
                           d.full_name AS doctor_name, d.room AS room, dept.department_name AS department
                    FROM appointments a
                    JOIN patients p ON p.id = a.patient_id
                    JOIN doctors d ON d.id = a.doctor_id
                    JOIN departments dept ON dept.id = a.department_id
                    WHERE a.id = ?
                    """,
                    (apt_id,),
                ).fetchone()
                return dict(created)
        except sqlite3.IntegrityError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Double-booking prevented by slot constraint.",
            ) from exc

    def reschedule_appointment(
        self, appointment_id: str, payload: AppointmentReschedule, actor_id: Optional[str], actor_name: str
    ) -> Dict[str, Any]:
        now = utc_now_iso()
        if self.db.mode == "supabase":
            existing = self.db.supabase.table("appointments").select("*").eq("id", appointment_id).single().execute().data
            if not existing:
                raise HTTPException(status_code=404, detail="Appointment not found")
            conflict = (
                self.db.supabase.table("appointments")
                .select("id")
                .eq("doctor_id", existing["doctor_id"])
                .eq("appointment_date", payload.appointment_date)
                .eq("appointment_time", payload.appointment_time)
                .neq("id", appointment_id)
                .not_.in_("appointment_status", ["cancelled", "no_show"])
                .execute()
                .data
            )
            if conflict:
                raise HTTPException(status_code=409, detail="Target slot is already booked.")
            updated = (
                self.db.supabase.table("appointments")
                .update(
                    {
                        "appointment_date": payload.appointment_date,
                        "appointment_time": payload.appointment_time,
                        "appointment_status": "rescheduled",
                        "notes": payload.notes if payload.notes is not None else existing.get("notes", ""),
                    }
                )
                .eq("id", appointment_id)
                .execute()
                .data[0]
            )
            self.audit.record(
                actor_id, actor_name, "Staff", "Appointment Change",
                "Rescheduled Appointment", "appointment", appointment_id,
                {"date": payload.appointment_date, "time": payload.appointment_time},
            )
            return updated

        with self.db.transaction() as tx:
            existing = tx.execute("SELECT * FROM appointments WHERE id = ?", (appointment_id,)).fetchone()
            if not existing:
                raise HTTPException(status_code=404, detail="Appointment not found")
            conflict = tx.execute(
                """
                SELECT id FROM appointments
                WHERE doctor_id = ? AND appointment_date = ? AND appointment_time = ?
                  AND id != ? AND appointment_status NOT IN ('cancelled', 'no_show')
                """,
                (existing["doctor_id"], payload.appointment_date, payload.appointment_time, appointment_id),
            ).fetchone()
            if conflict:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Target doctor slot is already occupied.",
                )
            tx.execute(
                """
                UPDATE appointments
                SET appointment_date = ?, appointment_time = ?, appointment_status = 'rescheduled',
                    notes = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    payload.appointment_date,
                    payload.appointment_time,
                    payload.notes if payload.notes is not None else existing["notes"],
                    now,
                    appointment_id,
                ),
            )
            # Update linked journey event for rescheduling
            jrn = tx.execute(
                "SELECT id FROM patient_journeys WHERE appointment_id = ? LIMIT 1", (appointment_id,)
            ).fetchone()
            if jrn:
                tx.execute(
                    "UPDATE patient_journeys SET current_stage = 'appointment_booking', updated_at = ? WHERE id = ?",
                    (now, jrn["id"]),
                )
                tx.execute(
                    """
                    INSERT INTO journey_events (id, journey_id, stage, event_description, event_status, actor, created_at)
                    VALUES (?, ?, 'appointment_booking', ?, 'completed', ?, ?)
                    """,
                    (
                        new_id("je"),
                        jrn["id"],
                        f"Rescheduled to {payload.appointment_date} at {payload.appointment_time}",
                        actor_name,
                        now,
                    ),
                )
            self.audit.record(
                actor_id, actor_name, "Staff", "Appointment Change",
                "Rescheduled Appointment", "appointment", appointment_id,
                {"date": payload.appointment_date, "time": payload.appointment_time},
                conn=tx,
            )
            return dict(tx.execute("SELECT * FROM appointments WHERE id = ?", (appointment_id,)).fetchone())

    def update_status(
        self, appointment_id: str, payload: AppointmentStatusUpdate, actor_id: Optional[str], actor_name: str
    ) -> Dict[str, Any]:
        now = utc_now_iso()
        if self.db.mode == "supabase":
            res = (
                self.db.supabase.table("appointments")
                .update({"appointment_status": payload.appointment_status})
                .eq("id", appointment_id)
                .execute()
            )
            if not res.data:
                raise HTTPException(status_code=404, detail="Appointment not found")
            self.audit.record(
                actor_id, actor_name, "Staff", "Appointment Change",
                f"Appointment Status → {payload.appointment_status}", "appointment", appointment_id,
                {"status": payload.appointment_status},
                status="Warning" if payload.appointment_status == "cancelled" else "Success",
            )
            return res.data[0]

        with self.db.transaction() as tx:
            existing = tx.execute("SELECT * FROM appointments WHERE id = ?", (appointment_id,)).fetchone()
            if not existing:
                raise HTTPException(status_code=404, detail="Appointment not found")
            tx.execute(
                "UPDATE appointments SET appointment_status = ?, updated_at = ? WHERE id = ?",
                (payload.appointment_status, now, appointment_id),
            )
            self.audit.record(
                actor_id, actor_name, "Staff", "Appointment Change",
                f"Appointment Status → {payload.appointment_status}", "appointment", appointment_id,
                {"status": payload.appointment_status},
                status="Warning" if payload.appointment_status == "cancelled" else "Success",
                conn=tx,
            )
            return dict(tx.execute("SELECT * FROM appointments WHERE id = ?", (appointment_id,)).fetchone())
