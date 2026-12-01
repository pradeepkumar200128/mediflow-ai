from datetime import datetime
from typing import Any, Dict, List
from app.database import DatabaseManager, today_date_iso


def _parse_dt(val: Any) -> Any:
    if not val or not isinstance(val, str):
        return None
    try:
        return datetime.fromisoformat(val.replace("Z", "+00:00").replace(" ", "T"))
    except ValueError:
        return None


class DashboardService:
    def __init__(self, db: DatabaseManager) -> None:
        self.db = db

    def get_overview_stats(self) -> Dict[str, Any]:
        today = today_date_iso()

        if self.db.mode == "supabase":
            convs = self.db.supabase.table("conversations").select("id, conversation_status, started_at, ended_at").execute().data or []
            apts = self.db.supabase.table("appointments").select("id, appointment_status, department_id").execute().data or []
            escs = self.db.supabase.table("emergency_escalations").select("id, escalation_status, urgency_level").execute().data or []
            journeys = self.db.supabase.table("patient_journeys").select("id, journey_status, current_stage").execute().data or []
            depts = self.db.supabase.table("departments").select("id, department_name").execute().data or []
        else:
            with self.db.read_conn() as conn:
                convs = [dict(r) for r in conn.execute("SELECT id, conversation_status, started_at, ended_at FROM conversations").fetchall()]
                apts = [dict(r) for r in conn.execute("SELECT id, appointment_status, department_id FROM appointments").fetchall()]
                escs = [dict(r) for r in conn.execute("SELECT id, escalation_status, urgency_level FROM emergency_escalations").fetchall()]
                journeys = [dict(r) for r in conn.execute("SELECT id, journey_status, current_stage FROM patient_journeys").fetchall()]
                depts = [dict(r) for r in conn.execute("SELECT id, department_name FROM departments").fetchall()]

        total_calls_today = sum(1 for c in convs if str(c.get("started_at", "")).startswith(today))
        active_conversations = sum(1 for c in convs if c.get("conversation_status") == "active")

        durations = []
        for c in convs:
            s_dt = _parse_dt(c.get("started_at"))
            e_dt = _parse_dt(c.get("ended_at"))
            if s_dt and e_dt:
                diff = int((e_dt - s_dt).total_seconds())
                if diff >= 0:
                    durations.append(diff)
        avg_call_duration_seconds = int(sum(durations) / len(durations)) if durations else 0

        total_appointments = len(apts)
        confirmed_appointments = sum(
            1 for a in apts if a.get("appointment_status") in ("confirmed", "scheduled", "checked_in")
        )
        rescheduled_appointments = sum(1 for a in apts if a.get("appointment_status") == "rescheduled")
        cancelled_appointments = sum(1 for a in apts if a.get("appointment_status") == "cancelled")

        pending_escalations = sum(1 for e in escs if e.get("escalation_status") != "Resolved")
        resolved_escalations = sum(1 for e in escs if e.get("escalation_status") == "Resolved")

        total_journeys = len(journeys)
        completed_journeys = sum(1 for j in journeys if j.get("journey_status") == "Completed")
        journey_completion_rate = round((completed_journeys / total_journeys) * 100, 1) if total_journeys > 0 else 0.0

        department_workload: List[Dict[str, Any]] = []
        for dept in depts:
            dept_apts = [
                a for a in apts
                if a.get("department_id") == dept["id"] and a.get("appointment_status") != "cancelled"
            ]
            count = len(dept_apts)
            utilization = min(100, count * 20)
            department_workload.append(
                {
                    "department_id": dept["id"],
                    "department_name": dept["department_name"],
                    "appointments_count": count,
                    "utilization_percent": utilization,
                }
            )

        return {
            "total_calls_today": total_calls_today,
            "active_conversations": active_conversations,
            "avg_call_duration_seconds": avg_call_duration_seconds,
            "total_appointments": total_appointments,
            "confirmed_appointments": confirmed_appointments,
            "rescheduled_appointments": rescheduled_appointments,
            "cancelled_appointments": cancelled_appointments,
            "pending_escalations": pending_escalations,
            "resolved_escalations": resolved_escalations,
            "journey_completion_rate": journey_completion_rate,
            "total_journeys": total_journeys,
            "department_workload": department_workload,
            "backend_mode": self.db.mode,
        }
