import json
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query

from app.auth import AuthActor, get_current_actor
from app.database import DatabaseManager, get_db, today_date_iso
from app.services.appointment_service import slots_for_doctor

router = APIRouter(tags=["Departments & Doctors"])


@router.get("/departments")
def list_departments(
    actor: AuthActor = Depends(get_current_actor),
    db: DatabaseManager = Depends(get_db),
):
    if db.mode == "supabase":
        depts = db.supabase.table("departments").select("*").order("department_name").execute().data or []
        docs = db.supabase.table("doctors").select("id, department_id").execute().data or []
        apts = db.supabase.table("appointments").select("id, department_id, appointment_status").execute().data or []
        for d in depts:
            d["active_doctors"] = sum(1 for doc in docs if doc.get("department_id") == d["id"])
            d["appointments_today"] = sum(
                1 for a in apts if a.get("department_id") == d["id"] and a.get("appointment_status") != "cancelled"
            )
        return depts

    with db.read_conn() as conn:
        depts = [dict(r) for r in conn.execute("SELECT * FROM departments ORDER BY department_name").fetchall()]
        for d in depts:
            doc_count = conn.execute("SELECT COUNT(*) FROM doctors WHERE department_id = ?", (d["id"],)).fetchone()[0]
            apt_count = conn.execute(
                "SELECT COUNT(*) FROM appointments WHERE department_id = ? AND appointment_status != 'cancelled'",
                (d["id"],),
            ).fetchone()[0]
            d["active_doctors"] = doc_count
            d["appointments_today"] = apt_count
        return depts


@router.get("/departments/{department_id}/availability")
def department_availability(
    department_id: str,
    date: str = Query(..., description="YYYY-MM-DD"),
    actor: AuthActor = Depends(get_current_actor),
    db: DatabaseManager = Depends(get_db),
):
    if db.mode == "supabase":
        docs = db.supabase.table("doctors").select("*").eq("department_id", department_id).execute().data or []
        return {"department_id": department_id, "date": date, "doctors": docs}

    with db.read_conn() as conn:
        dept = conn.execute("SELECT * FROM departments WHERE id = ?", (department_id,)).fetchone()
        if not dept:
            raise HTTPException(status_code=404, detail="Department not found")
        docs = [dict(r) for r in conn.execute("SELECT * FROM doctors WHERE department_id = ?", (department_id,)).fetchall()]
        for doc in docs:
            booked = conn.execute(
                """
                SELECT COUNT(*) FROM appointments
                WHERE doctor_id = ? AND appointment_date = ? AND appointment_status NOT IN ('cancelled', 'no_show')
                """,
                (doc["id"], date),
            ).fetchone()[0]
            doc["booked_on_date"] = booked
            doc["remaining_capacity"] = max(0, doc["daily_capacity"] - booked)
        return {"department": dict(dept), "date": date, "doctors": docs}


@router.get("/doctors")
def list_doctors(
    department_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(get_current_actor),
    db: DatabaseManager = Depends(get_db),
):
    today = today_date_iso()
    if db.mode == "supabase":
        q = db.supabase.table("doctors").select("*, departments(department_name)").order("full_name")
        if department_id:
            q = q.eq("department_id", department_id)
        rows = q.execute().data or []
        apts = (
            db.supabase.table("appointments")
            .select("doctor_id, appointment_time, appointment_date, appointment_status")
            .eq("appointment_date", today)
            .execute()
            .data
            or []
        )
        enriched = []
        for r in rows:
            booked_slots = {
                a["appointment_time"]
                for a in apts
                if a.get("doctor_id") == r["id"] and a.get("appointment_status") not in ("cancelled", "no_show")
            }
            dept = r.get("departments") or {}
            doc_slots = slots_for_doctor(r.get("schedule_summary"), r.get("consultation_duration", 30))
            enriched.append(
                {
                    **r,
                    "department_name": dept.get("department_name", "General"),
                    "booked_today": len(booked_slots),
                    "available_slots": [s for s in doc_slots if s not in booked_slots][:14],
                }
            )
        return enriched

    sql = """
        SELECT d.*, dept.department_name
        FROM doctors d
        JOIN departments dept ON dept.id = d.department_id
        WHERE 1=1
    """
    params = []
    if department_id:
        sql += " AND d.department_id = ?"
        params.append(department_id)
    sql += " ORDER BY d.full_name"
    with db.read_conn() as conn:
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
        apts = conn.execute(
            "SELECT doctor_id, appointment_time, appointment_status FROM appointments WHERE appointment_date = ?",
            (today,),
        ).fetchall()
        for r in rows:
            if isinstance(r.get("languages"), str):
                r["languages"] = json.loads(r["languages"])
            booked_slots = {
                a["appointment_time"]
                for a in apts
                if a["doctor_id"] == r["id"] and a["appointment_status"] not in ("cancelled", "no_show")
            }
            doc_slots = slots_for_doctor(r.get("schedule_summary"), r.get("consultation_duration", 30))
            r["booked_today"] = len(booked_slots)
            r["available_slots"] = [s for s in doc_slots if s not in booked_slots][:14]
        return rows
