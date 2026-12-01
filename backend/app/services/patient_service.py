from typing import Any, Dict, List, Optional
from fastapi import HTTPException

from app.database import DatabaseManager, new_id, new_uuid, safe_uuid, utc_now_iso
from app.schemas.models import PatientCreate, PatientUpdate
from app.services.audit_service import AuditService


class PatientService:
    def __init__(self, db: DatabaseManager, audit: AuditService) -> None:
        self.db = db
        self.audit = audit

    def list_patients(
        self,
        search: Optional[str] = None,
        verification_status: Optional[str] = None,
        department: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        if self.db.mode == "supabase":
            q = self.db.supabase.table("patients").select("*").order("created_at", desc=True)
            if verification_status:
                q = q.eq("verification_status", verification_status)
            if department:
                q = q.eq("primary_department", department)
            rows = q.execute().data or []
            if search:
                s = search.lower()
                rows = [
                    r for r in rows
                    if s in (r.get("full_name") or "").lower()
                    or s in (r.get("patient_code") or "").lower()
                    or s in (r.get("phone") or "").lower()
                ]
            return rows

        sql = "SELECT * FROM patients WHERE 1=1"
        params: List[Any] = []
        if verification_status:
            sql += " AND verification_status = ?"
            params.append(verification_status)
        if department:
            sql += " AND primary_department = ?"
            params.append(department)
        if search:
            like = f"%{search.lower()}%"
            sql += " AND (LOWER(full_name) LIKE ? OR LOWER(patient_code) LIKE ? OR LOWER(phone) LIKE ? OR LOWER(primary_department) LIKE ?)"
            params.extend([like, like, like, like])
        sql += " ORDER BY created_at DESC"
        with self.db.read_conn() as conn:
            return [dict(r) for r in conn.execute(sql, params).fetchall()]

    def get_patient_detail(self, patient_id: str) -> Dict[str, Any]:
        if self.db.mode == "supabase":
            if not safe_uuid(patient_id):
                raise HTTPException(status_code=404, detail="Patient not found")
            p_res = self.db.supabase.table("patients").select("*").eq("id", patient_id).single().execute()
            if not p_res.data:
                raise HTTPException(status_code=404, detail="Patient not found")
            patient = p_res.data
            apts_raw = (
                self.db.supabase.table("appointments")
                .select("*, doctors(full_name, room), departments(department_name)")
                .eq("patient_id", patient_id)
                .order("appointment_date", desc=True)
                .execute()
                .data
                or []
            )
            apts = [
                {
                    **a,
                    "doctor_name": (a.get("doctors") or {}).get("full_name", "Physician"),
                    "room": (a.get("doctors") or {}).get("room", "Suite 100"),
                    "department_name": (a.get("departments") or {}).get("department_name", "General"),
                }
                for a in apts_raw
            ]
            convs = self.db.supabase.table("conversations").select("*").eq("patient_id", patient_id).order("started_at", desc=True).execute().data or []
            journeys_raw = self.db.supabase.table("patient_journeys").select("*, journey_events(*)").eq("patient_id", patient_id).execute().data or []
            journeys = [
                {
                    **j,
                    "events": sorted(j.get("journey_events") or [], key=lambda e: e.get("created_at", "")),
                }
                for j in journeys_raw
            ]
            patient["appointments"] = apts
            patient["conversations"] = convs
            patient["journeys"] = journeys
            return patient

        with self.db.read_conn() as conn:
            row = conn.execute("SELECT * FROM patients WHERE id = ?", (patient_id,)).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Patient not found")
            patient = dict(row)
            apts = conn.execute(
                """
                SELECT a.*, d.full_name AS doctor_name, dept.department_name
                FROM appointments a
                JOIN doctors d ON d.id = a.doctor_id
                JOIN departments dept ON dept.id = a.department_id
                WHERE a.patient_id = ?
                ORDER BY a.appointment_date DESC
                """,
                (patient_id,),
            ).fetchall()
            convs = conn.execute(
                "SELECT * FROM conversations WHERE patient_id = ? ORDER BY started_at DESC",
                (patient_id,),
            ).fetchall()
            journeys = conn.execute(
                "SELECT * FROM patient_journeys WHERE patient_id = ? ORDER BY created_at DESC",
                (patient_id,),
            ).fetchall()
            patient["appointments"] = [dict(a) for a in apts]
            patient["conversations"] = [dict(c) for c in convs]
            patient["journeys"] = [dict(j) for j in journeys]
            return patient

    def create_patient(
        self, payload: PatientCreate, actor_id: Optional[str], actor_name: str
    ) -> Dict[str, Any]:
        now = utc_now_iso()
        is_sb = self.db.mode == "supabase"
        patient_id = new_uuid() if is_sb else new_id("pat")
        mrn = f"MRN-{885500 + int(patient_id.split('-')[-1][:4], 16) % 9000}"

        record = {
            "id": patient_id,
            "patient_code": mrn,
            "full_name": payload.full_name.strip(),
            "date_of_birth": payload.date_of_birth,
            "gender": payload.gender,
            "phone": payload.phone.strip(),
            "email": payload.email or "",
            "address": payload.address,
            "emergency_contact": payload.emergency_contact,
            "preferred_language": payload.preferred_language,
            "insurance_provider": payload.insurance_provider,
            "insurance_member_id": payload.insurance_member_id,
            "primary_department": payload.primary_department,
            "verification_status": payload.verification_status,
            "created_at": now,
            "updated_at": now,
        }

        if self.db.mode == "supabase":
            res = self.db.supabase.table("patients").insert(record).execute()
            created = res.data[0]
            self.audit.record(
                actor_id, actor_name, "Staff", "System",
                "Registered New Patient Record", "patient", patient_id,
                {"patient_code": mrn, "full_name": record["full_name"]},
            )
            return created

        with self.db.transaction() as tx:
            tx.execute(
                """
                INSERT INTO patients (
                    id, patient_code, full_name, date_of_birth, gender, phone, email, address,
                    emergency_contact, preferred_language, insurance_provider, insurance_member_id,
                    primary_department, verification_status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    record["id"], record["patient_code"], record["full_name"], record["date_of_birth"],
                    record["gender"], record["phone"], record["email"], record["address"],
                    record["emergency_contact"], record["preferred_language"], record["insurance_provider"],
                    record["insurance_member_id"], record["primary_department"], record["verification_status"],
                    now, now,
                ),
            )
            self.audit.record(
                actor_id, actor_name, "Staff", "System",
                "Registered New Patient Record", "patient", patient_id,
                {"patient_code": mrn, "full_name": record["full_name"]},
                conn=tx,
            )
        return record

    def update_patient(
        self, patient_id: str, payload: PatientUpdate, actor_id: Optional[str], actor_name: str
    ) -> Dict[str, Any]:
        updates = payload.model_dump(exclude_unset=True)
        if not updates:
            return self.get_patient_detail(patient_id)

        now = utc_now_iso()
        if self.db.mode == "supabase":
            res = self.db.supabase.table("patients").update(updates).eq("id", patient_id).execute()
            if not res.data:
                raise HTTPException(status_code=404, detail="Patient not found")
            self.audit.record(
                actor_id, actor_name, "Staff", "System",
                "Updated Patient Record", "patient", patient_id,
                {"updated_fields": list(updates.keys())},
            )
            return res.data[0]

        with self.db.transaction() as tx:
            existing = tx.execute("SELECT * FROM patients WHERE id = ?", (patient_id,)).fetchone()
            if not existing:
                raise HTTPException(status_code=404, detail="Patient not found")
            set_clauses = ", ".join(f"{k} = ?" for k in updates.keys())
            values = list(updates.values()) + [now, patient_id]
            tx.execute(f"UPDATE patients SET {set_clauses}, updated_at = ? WHERE id = ?", values)
            self.audit.record(
                actor_id, actor_name, "Staff", "System",
                "Updated Patient Record", "patient", patient_id,
                {"updated_fields": list(updates.keys())},
                conn=tx,
            )
            row = tx.execute("SELECT * FROM patients WHERE id = ?", (patient_id,)).fetchone()
            return dict(row)

    def verify_patient(
        self, patient_id: str, verification_status: str, actor_id: Optional[str], actor_name: str
    ) -> Dict[str, Any]:
        return self.update_patient(
            patient_id,
            PatientUpdate(verification_status=verification_status),  # type: ignore[arg-type]
            actor_id,
            actor_name,
        )
