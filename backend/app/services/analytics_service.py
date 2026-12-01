from concurrent.futures import ThreadPoolExecutor
import csv
import io
import json
import logging
import re
import threading
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException
from google import genai

from app.config import get_settings
from app.database import DatabaseManager, today_date_iso, utc_now_iso
from app.services.appointment_service import AppointmentService
from app.services.audit_service import AuditService
from app.services.journey_service import ADVANCED_STAGE_DEFS, JourneyService
from app.services.orchestration_service import OrchestrationService
from app.services.patient_service import PatientService
from app.services.pdf_report import build_operational_pdf

logger = logging.getLogger("mediflow.analytics")


def _parse_iso_dt(val: Any) -> Optional[datetime]:
    if not val or not isinstance(val, str):
        return None
    s = val.strip()
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00").replace(" ", "T"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        else:
            dt = dt.astimezone(timezone.utc)
        return dt
    except ValueError:
        return None


def _parse_date(val: Any) -> Optional[date]:
    if not val or not isinstance(val, str):
        return None
    try:
        return date.fromisoformat(val.strip()[:10])
    except ValueError:
        return None


def _parse_hour_from_slot(slot: str) -> Optional[int]:
    if not slot:
        return None
    m = re.match(r"^\s*(\d{1,2}):(\d{2})\s*(AM|PM)?\s*$", slot.strip(), re.I)
    if not m:
        return None
    hh = int(m.group(1))
    ampm = (m.group(3) or "").upper()
    if ampm == "PM" and hh < 12:
        hh += 12
    elif ampm == "AM" and hh == 12:
        hh = 0
    if 0 <= hh <= 23:
        return hh
    return None


def _resolve_date_window(
    date_range: str = "today",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> Tuple[date, date, Optional[date], Optional[date], str]:
    today = _parse_date(today_date_iso()) or date.today()
    rng = (date_range or "today").strip().lower()

    if rng == "yesterday":
        s = today - timedelta(days=1)
        e = s
    elif rng == "7d":
        e = today
        s = today - timedelta(days=6)
    elif rng == "30d":
        e = today
        s = today - timedelta(days=29)
    elif rng == "custom" and start_date and end_date:
        s = _parse_date(start_date) or today
        e = _parse_date(end_date) or s
        if e < s:
            s, e = e, s
    else:
        rng = "today"
        s = today
        e = today

    span_days = (e - s).days + 1
    prev_e = s - timedelta(days=1)
    prev_s = prev_e - timedelta(days=span_days - 1)
    return s, e, prev_s, prev_e, rng


def _in_date_window(val: Any, start_d: date, end_d: date) -> bool:
    d = _parse_date(str(val or ""))
    if not d:
        return False
    return start_d <= d <= end_d


def _safe_pct(num: float, den: float) -> Optional[float]:
    if den <= 0:
        return None
    return round((num / den) * 100.0, 1)


def _prev_comparison(current: float, previous: float, has_prior_records: bool) -> Dict[str, Any]:
    if not has_prior_records:
        return {
            "previous_value": None,
            "delta": None,
            "delta_percent": None,
            "sufficient_data": False,
            "label": "Insufficient historical data",
        }
    delta = round(current - previous, 2)
    pct = round(((current - previous) / previous) * 100.0, 1) if previous > 0 else None
    return {
        "previous_value": previous,
        "delta": delta,
        "delta_percent": pct,
        "sufficient_data": True,
        "label": f"{'+' if delta > 0 else ''}{delta} vs prior period",
    }


_ANALYTICS_CACHE_LOCK = threading.Lock()  # kept unused; zero cross-request staleness


class AnalyticsService:
    """Computes verified hospital operations & administrative analytics strictly from live DB records."""

    def __init__(self, db: DatabaseManager) -> None:
        self.db = db
        self.audit = AuditService(db)
        self.patient_svc = PatientService(db, self.audit)
        self.journey_svc = JourneyService(db, self.audit)
        self.apt_svc = AppointmentService(db, self.audit, self.journey_svc)
        self.orch_svc = OrchestrationService(db)
        self.settings = get_settings()

    def _fetch_all_sources(self) -> Dict[str, Any]:
        if self.db.mode == "supabase":
            with ThreadPoolExecutor(max_workers=8) as pool:
                f_pats = pool.submit(self.patient_svc.list_patients)
                f_apts = pool.submit(self.apt_svc.list_appointments)
                f_jrns = pool.submit(self.journey_svc.list_journeys)
                f_chks = pool.submit(self.orch_svc.list_checkins)
                f_qs = pool.submit(self.orch_svc.list_queues)
                f_bills = pool.submit(self.orch_svc.list_bills)
                f_reps = pool.submit(self.orch_svc.list_reports)
                f_fus = pool.submit(self.orch_svc.list_followups)
                f_docs = pool.submit(self.orch_svc._fetch_doctors_map)
                f_depts = pool.submit(self.orch_svc._fetch_departments_map)
                f_convs = pool.submit(
                    lambda: (
                        self.db.supabase.table("conversations")
                        .select("id, patient_id, conversation_status, started_at, ended_at, language, intent")
                        .execute()
                        .data
                        or []
                    )
                )
                f_escs = pool.submit(
                    lambda: (
                        self.db.supabase.table("emergency_escalations")
                        .select("id, escalation_status, urgency_level, created_at")
                        .execute()
                        .data
                        or []
                    )
                )

                patients = f_pats.result()
                apts = f_apts.result()
                journeys = f_jrns.result()
                checkins = f_chks.result()
                queues = f_qs.result()
                bills = f_bills.result()
                reports = f_reps.result()
                followups = f_fus.result()
                doctors_map = f_docs.result()
                depts_map = f_depts.result()
                convs = f_convs.result()
                escs = f_escs.result()
        else:
            patients = self.patient_svc.list_patients()
            apts = self.apt_svc.list_appointments()
            journeys = self.journey_svc.list_journeys()
            checkins = self.orch_svc.list_checkins()
            queues = self.orch_svc.list_queues()
            bills = self.orch_svc.list_bills()
            reports = self.orch_svc.list_reports()
            followups = self.orch_svc.list_followups()
            doctors_map = self.orch_svc._fetch_doctors_map()
            depts_map = self.orch_svc._fetch_departments_map()
            with self.db.read_conn() as conn:
                convs = [dict(r) for r in conn.execute("SELECT id, patient_id, conversation_status, started_at, ended_at, language, intent FROM conversations").fetchall()]
                escs = [dict(r) for r in conn.execute("SELECT id, escalation_status, urgency_level, created_at FROM emergency_escalations").fetchall()]

        return {
            "patients": patients,
            "appointments": apts,
            "journeys": journeys,
            "checkins": checkins,
            "queues": queues,
            "bills": bills,
            "reports": reports,
            "followups": followups,
            "doctors": list(doctors_map.values()),
            "doctors_map": doctors_map,
            "departments": list(depts_map.values()),
            "departments_map": depts_map,
            "conversations": convs,
            "escalations": escs,
        }

    def _filter_appointments(
        self,
        apts: List[Dict[str, Any]],
        start_d: date,
        end_d: date,
        department_id: Optional[str] = None,
        doctor_id: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        out = []
        for a in apts:
            if not _in_date_window(a.get("appointment_date"), start_d, end_d):
                continue
            if department_id and a.get("department_id") != department_id:
                continue
            if doctor_id and a.get("doctor_id") != doctor_id:
                continue
            out.append(a)
        return out

    def _filter_checkins(
        self,
        checkins: List[Dict[str, Any]],
        start_d: date,
        end_d: date,
        department_id: Optional[str] = None,
        doctor_id: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        out = []
        for c in checkins:
            if not _in_date_window(c.get("arrival_time") or c.get("created_at"), start_d, end_d):
                continue
            if department_id and c.get("department_id") != department_id:
                continue
            if doctor_id and c.get("doctor_id") != doctor_id:
                continue
            out.append(c)
        return out

    def _filter_queues(
        self,
        queues: List[Dict[str, Any]],
        start_d: date,
        end_d: date,
        department_id: Optional[str] = None,
        doctor_id: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        out = []
        for q in queues:
            if not _in_date_window(q.get("queue_date") or q.get("created_at"), start_d, end_d):
                continue
            if department_id and q.get("department_id") != department_id:
                continue
            if doctor_id and q.get("doctor_id") != doctor_id:
                continue
            out.append(q)
        return out

    # --- 1. HOSPITAL OVERVIEW DASHBOARD ---
    def get_hospital_overview(
        self,
        date_range: str = "today",
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        department_id: Optional[str] = None,
        doctor_id: Optional[str] = None,
        actor_role: str = "admin",
        src: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        s_d, e_d, prev_s, prev_e, rng = _resolve_date_window(date_range, start_date, end_date)
        src = src or self._fetch_all_sources()
        today = _parse_date(today_date_iso()) or date.today()

        apts = self._filter_appointments(src["appointments"], s_d, e_d, department_id, doctor_id)
        prev_apts = (
            self._filter_appointments(src["appointments"], prev_s, prev_e, department_id, doctor_id)
            if prev_s and prev_e
            else []
        )
        chks = self._filter_checkins(src["checkins"], s_d, e_d, department_id, doctor_id)
        prev_chks = (
            self._filter_checkins(src["checkins"], prev_s, prev_e, department_id, doctor_id)
            if prev_s and prev_e
            else []
        )
        qs = self._filter_queues(src["queues"], s_d, e_d, department_id, doctor_id)

        # Patient counts
        all_patients = src["patients"]
        if department_id:
            dept_name = src["departments_map"].get(department_id, {}).get("department_name")
            scoped_patients = [p for p in all_patients if not dept_name or p.get("primary_department") == dept_name]
        else:
            scoped_patients = all_patients

        today_apts = self._filter_appointments(src["appointments"], today, today, department_id, doctor_id)
        today_chks = self._filter_checkins(src["checkins"], today, today, department_id, doctor_id)
        visiting_today_pids = {
            a["patient_id"] for a in today_apts if a.get("appointment_status") not in ("cancelled", "no_show")
        } | {c["patient_id"] for c in today_chks if c.get("checkin_status") != "Cancelled"}

        # First-ever appointment date per patient to classify New vs Returning strictly
        first_apt_by_pat: Dict[str, date] = {}
        for a in src["appointments"]:
            d = _parse_date(a.get("appointment_date"))
            pid = a.get("patient_id")
            if d and pid:
                if pid not in first_apt_by_pat or d < first_apt_by_pat[pid]:
                    first_apt_by_pat[pid] = d

        period_patient_ids = {a["patient_id"] for a in apts} | {c["patient_id"] for c in chks}
        new_patients_count = 0
        returning_patients_count = 0
        for pid in period_patient_ids:
            pat_apts = [a for a in apts if a["patient_id"] == pid]
            first_d = first_apt_by_pat.get(pid)
            is_new_visit_type = any(a.get("appointment_type") == "New Consultation" for a in pat_apts)
            if is_new_visit_type or (first_d and s_d <= first_d <= e_d and len([a for a in src["appointments"] if a["patient_id"] == pid]) <= 1):
                new_patients_count += 1
            else:
                returning_patients_count += 1

        # Appointment statuses in selected filter scope
        confirmed = sum(1 for a in apts if a.get("appointment_status") in ("confirmed", "scheduled", "rescheduled", "checked_in"))
        completed_apts = sum(1 for a in apts if a.get("appointment_status") == "completed")
        cancelled = sum(1 for a in apts if a.get("appointment_status") == "cancelled")
        no_show = sum(1 for a in apts if a.get("appointment_status") == "no_show")

        # Journeys, Check-ins, Queue, Consultations, Follow-ups
        journeys = src["journeys"]
        if department_id:
            dept_name = src["departments_map"].get(department_id, {}).get("department_name")
            journeys = [j for j in journeys if not dept_name or j.get("department") == dept_name]
        active_journeys = sum(1 for j in journeys if j.get("journey_status") != "Completed")

        checked_in_count = sum(1 for c in chks if c.get("checkin_status") != "Cancelled")
        waiting_consultation = sum(1 for q in qs if q.get("queue_status") in ("waiting", "called"))
        completed_consultations = max(
            sum(1 for q in qs if q.get("queue_status") == "completed"),
            completed_apts,
        )

        followups = src["followups"]
        if department_id:
            followups = [f for f in followups if f.get("department_id") == department_id]
        if doctor_id:
            followups = [f for f in followups if f.get("doctor_id") == doctor_id]
        pending_followups = sum(1 for f in followups if f.get("followup_category") in ("Upcoming", "Overdue"))

        # Previous period baseline availability check
        has_prior_apts = len(prev_apts) > 0
        prev_completed = sum(1 for a in prev_apts if a.get("appointment_status") == "completed")
        prev_cancelled = sum(1 for a in prev_apts if a.get("appointment_status") == "cancelled")
        prev_checked_in = sum(1 for c in prev_chks if c.get("checkin_status") != "Cancelled")

        return {
            "scope": {
                "date_range": rng,
                "start_date": s_d.isoformat(),
                "end_date": e_d.isoformat(),
                "previous_start_date": prev_s.isoformat() if prev_s else None,
                "previous_end_date": prev_e.isoformat() if prev_e else None,
                "department_id": department_id,
                "doctor_id": doctor_id,
                "actor_role": actor_role,
            },
            "metrics": {
                "total_patients_registered": len(scoped_patients),
                "patients_visiting_today": len(visiting_today_pids),
                "new_patients": new_patients_count,
                "returning_patients": returning_patients_count,
                "appointments_scheduled_today": len(today_apts),
                "appointments_in_period": len(apts),
                "confirmed_appointments": confirmed,
                "completed_appointments": completed_apts,
                "cancelled_appointments": cancelled,
                "no_show_appointments": no_show,
                "active_patient_journeys": active_journeys,
                "patients_checked_in": checked_in_count,
                "patients_waiting_for_consultation": waiting_consultation,
                "completed_consultations": completed_consultations,
                "pending_followups": pending_followups,
            },
            "comparisons": {
                "appointments_in_period": _prev_comparison(len(apts), len(prev_apts), has_prior_apts),
                "completed_appointments": _prev_comparison(completed_apts, prev_completed, has_prior_apts),
                "cancelled_appointments": _prev_comparison(cancelled, prev_cancelled, has_prior_apts),
                "patients_checked_in": _prev_comparison(checked_in_count, prev_checked_in, len(prev_chks) > 0),
            },
            "generated_at": utc_now_iso(),
            "backend_mode": self.db.mode,
        }

    # --- 2. DOCTOR PERFORMANCE ANALYTICS ---
    def get_doctor_performance(
        self,
        date_range: str = "7d",
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        department_id: Optional[str] = None,
        doctor_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        s_d, e_d, _, _, rng = _resolve_date_window(date_range, start_date, end_date)
        src = self._fetch_all_sources()
        today = today_date_iso()

        docs = src["doctors"]
        if department_id:
            docs = [d for d in docs if d.get("department_id") == department_id]
        if doctor_id:
            docs = [d for d in docs if d.get("id") == doctor_id]

        apts = self._filter_appointments(src["appointments"], s_d, e_d, department_id, doctor_id)
        qs = self._filter_queues(src["queues"], s_d, e_d, department_id, doctor_id)
        chks_by_id = {c["id"]: c for c in src["checkins"]}

        rows: List[Dict[str, Any]] = []
        for d in docs:
            did = d["id"]
            d_apts = [a for a in apts if a.get("doctor_id") == did]
            all_doc_apts = [a for a in src["appointments"] if a.get("doctor_id") == did]
            d_qs = [q for q in qs if q.get("doctor_id") == did]

            scheduled = len(d_apts)
            completed = sum(1 for a in d_apts if a.get("appointment_status") == "completed")
            cancelled = sum(1 for a in d_apts if a.get("appointment_status") == "cancelled")
            no_show = sum(1 for a in d_apts if a.get("appointment_status") == "no_show")
            upcoming = sum(
                1
                for a in all_doc_apts
                if str(a.get("appointment_date", "")) >= today
                and a.get("appointment_status") in ("confirmed", "scheduled", "rescheduled", "checked_in")
            )

            # Reliable wait times ONLY from actual arrival/created_at -> called_at / consultation_started_at
            wait_mins: List[float] = []
            consult_mins: List[float] = []
            for q in d_qs:
                chk = chks_by_id.get(q.get("checkin_id") or "")
                arr_dt = _parse_iso_dt((chk or {}).get("arrival_time")) or _parse_iso_dt(q.get("created_at"))
                call_dt = _parse_iso_dt(q.get("called_at")) or _parse_iso_dt(q.get("consultation_started_at"))
                if arr_dt and call_dt and call_dt >= arr_dt:
                    wait_mins.append(round((call_dt - arr_dt).total_seconds() / 60.0, 1))

                cs_dt = _parse_iso_dt(q.get("consultation_started_at"))
                ce_dt = _parse_iso_dt(q.get("completed_at"))
                if cs_dt and ce_dt and ce_dt >= cs_dt:
                    consult_mins.append(round((ce_dt - cs_dt).total_seconds() / 60.0, 1))

            cap = max(int(d.get("daily_capacity") or 12), 1)
            span_days = max((e_d - s_d).days + 1, 1)
            active_apts = scheduled - cancelled
            workload_pct = round(min(100.0, (active_apts / (cap * span_days)) * 100.0), 1)

            rows.append(
                {
                    "doctor_id": did,
                    "doctor_name": d.get("full_name", "Physician"),
                    "department_id": d.get("department_id"),
                    "department_name": d.get("department_name", "General"),
                    "specialization": d.get("specialization", ""),
                    "availability_status": d.get("availability_status", "Available"),
                    "room": d.get("room", ""),
                    "daily_capacity": cap,
                    "appointments_scheduled": scheduled,
                    "completed_consultations": completed,
                    "cancelled_appointments": cancelled,
                    "no_show_count": no_show,
                    "upcoming_appointments": upcoming,
                    "workload_percent": workload_pct,
                    "avg_waiting_minutes": round(sum(wait_mins) / len(wait_mins), 1) if wait_mins else None,
                    "waiting_sample_count": len(wait_mins),
                    "waiting_data_status": "Measured from timestamps" if wait_mins else "Insufficient data",
                    "avg_consultation_minutes": round(sum(consult_mins) / len(consult_mins), 1) if consult_mins else None,
                    "consultation_sample_count": len(consult_mins),
                    "consultation_data_status": "Measured from timestamps" if consult_mins else "Insufficient data",
                }
            )

        rows.sort(key=lambda r: r["appointments_scheduled"], reverse=True)
        return {
            "scope": {"date_range": rng, "start_date": s_d.isoformat(), "end_date": e_d.isoformat()},
            "doctors": rows,
        }

    # --- 3. DEPARTMENT-WISE ANALYTICS ---
    def get_department_analytics(
        self,
        date_range: str = "7d",
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        department_id: Optional[str] = None,
        src: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        s_d, e_d, _, _, rng = _resolve_date_window(date_range, start_date, end_date)
        src = src or self._fetch_all_sources()

        depts = src["departments"]
        if department_id:
            depts = [dp for dp in depts if dp["id"] == department_id]

        apts = self._filter_appointments(src["appointments"], s_d, e_d, department_id, None)
        qs = self._filter_queues(src["queues"], s_d, e_d, department_id, None)
        span_days = max((e_d - s_d).days + 1, 1)

        dept_rows: List[Dict[str, Any]] = []
        hourly_counts: Dict[int, int] = {}
        daily_cancel_map: Dict[str, Dict[str, int]] = {}

        for a in apts:
            hh = _parse_hour_from_slot(str(a.get("appointment_time") or ""))
            if hh is not None:
                hourly_counts[hh] = hourly_counts.get(hh, 0) + 1
            dt_key = str(a.get("appointment_date") or "")[:10]
            if dt_key:
                bucket = daily_cancel_map.setdefault(dt_key, {"total": 0, "cancelled": 0, "no_show": 0})
                bucket["total"] += 1
                if a.get("appointment_status") == "cancelled":
                    bucket["cancelled"] += 1
                elif a.get("appointment_status") == "no_show":
                    bucket["no_show"] += 1

        for dp in depts:
            did = dp["id"]
            d_apts = [a for a in apts if a.get("department_id") == did]
            d_qs = [q for q in qs if q.get("department_id") == did]
            d_docs = [doc for doc in src["doctors"] if doc.get("department_id") == did]

            total = len(d_apts)
            waiting = sum(1 for q in d_qs if q.get("queue_status") in ("waiting", "called"))
            completed = sum(1 for a in d_apts if a.get("appointment_status") == "completed")
            pending = sum(1 for a in d_apts if a.get("appointment_status") in ("confirmed", "scheduled", "rescheduled", "checked_in"))
            cancelled = sum(1 for a in d_apts if a.get("appointment_status") == "cancelled")
            avail_docs = sum(1 for doc in d_docs if doc.get("availability_status") in ("Available", "In Consultation"))
            total_cap = max(sum(int(doc.get("daily_capacity") or 12) for doc in d_docs), 1)
            workload_pct = round(min(100.0, ((total - cancelled) / (total_cap * span_days)) * 100.0), 1)

            dept_hours: Dict[int, int] = {}
            for a in d_apts:
                hh = _parse_hour_from_slot(str(a.get("appointment_time") or ""))
                if hh is not None:
                    dept_hours[hh] = dept_hours.get(hh, 0) + 1
            peak_hr = max(dept_hours.items(), key=lambda kv: kv[1])[0] if dept_hours else None

            dept_rows.append(
                {
                    "department_id": did,
                    "department_name": dp["department_name"],
                    "total_appointments": total,
                    "patients_waiting": waiting,
                    "consultations_completed": completed,
                    "pending_appointments": pending,
                    "cancelled_appointments": cancelled,
                    "cancellation_rate": _safe_pct(cancelled, total) or 0.0,
                    "available_doctors": avail_docs,
                    "total_doctors": len(d_docs),
                    "workload_percent": workload_pct,
                    "peak_hour_label": f"{peak_hr:02d}:00" if peak_hr is not None else "Insufficient data",
                }
            )

        peak_hours = [
            {"hour": f"{h:02d}:00", "visits": cnt}
            for h, cnt in sorted(hourly_counts.items())
        ]
        cancellation_trends = [
            {
                "date": dt,
                "total": vals["total"],
                "cancelled": vals["cancelled"],
                "no_show": vals["no_show"],
                "cancellation_rate": _safe_pct(vals["cancelled"], vals["total"]) or 0.0,
            }
            for dt, vals in sorted(daily_cancel_map.items())
        ]

        return {
            "scope": {"date_range": rng, "start_date": s_d.isoformat(), "end_date": e_d.isoformat()},
            "departments": dept_rows,
            "peak_visiting_hours": peak_hours,
            "cancellation_trends": cancellation_trends,
        }

    # --- 4. QUEUE & WAITING-TIME ANALYTICS ---
    def get_queue_analytics(
        self,
        date_range: str = "today",
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        department_id: Optional[str] = None,
        doctor_id: Optional[str] = None,
        include_emergency_cases: bool = True,
        src: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        s_d, e_d, _, _, rng = _resolve_date_window(date_range, start_date, end_date)
        src = src or self._fetch_all_sources()

        qs = self._filter_queues(src["queues"], s_d, e_d, department_id, doctor_id)
        chks_by_id = {c["id"]: c for c in src["checkins"]}

        waiting_entries = [q for q in qs if q.get("queue_status") in ("waiting", "called")]
        completed_entries = [q for q in qs if q.get("queue_status") == "completed"]
        finished_or_active = [q for q in qs if q.get("queue_status") != "cancelled"]

        wait_samples: List[float] = []
        longest_waiting: List[Dict[str, Any]] = []
        hour_buckets: Dict[int, int] = {}

        now_dt = _parse_iso_dt(utc_now_iso()) or datetime.now(timezone.utc)

        for q in qs:
            chk = chks_by_id.get(q.get("checkin_id") or "")
            arr_dt = _parse_iso_dt((chk or {}).get("arrival_time")) or _parse_iso_dt(q.get("created_at"))
            if arr_dt:
                hour_buckets[arr_dt.hour] = hour_buckets.get(arr_dt.hour, 0) + 1

            call_dt = _parse_iso_dt(q.get("called_at")) or _parse_iso_dt(q.get("consultation_started_at"))
            if arr_dt and call_dt and call_dt >= arr_dt:
                wait_samples.append(round((call_dt - arr_dt).total_seconds() / 60.0, 1))

            if q.get("queue_status") in ("waiting", "called") and arr_dt:
                elapsed_min = max(round((now_dt - arr_dt).total_seconds() / 60.0, 1), 0.0)
                longest_waiting.append(
                    {
                        "queue_id": q["id"],
                        "token_number": q.get("token_number"),
                        "department_name": q.get("department_name"),
                        "doctor_name": q.get("doctor_name"),
                        "priority_level": q.get("priority_level", "Normal"),
                        "queue_status": q.get("queue_status"),
                        "waiting_minutes": elapsed_min,
                    }
                )

        longest_waiting.sort(key=lambda x: x["waiting_minutes"], reverse=True)

        by_dept_map: Dict[str, int] = {}
        by_doc_map: Dict[str, int] = {}
        for q in waiting_entries:
            dn = str(q.get("department_name") or "General")
            by_dept_map[dn] = by_dept_map.get(dn, 0) + 1
            docn = str(q.get("doctor_name") or "Physician")
            by_doc_map[docn] = by_doc_map.get(docn, 0) + 1

        emergency_raw = [q for q in qs if q.get("priority_level") == "Emergency"]
        emergency_section: Dict[str, Any]
        if include_emergency_cases:
            emergency_section = {
                "authorized": True,
                "count": len(emergency_raw),
                "cases": [
                    {
                        "queue_id": q["id"],
                        "token_number": q.get("token_number"),
                        "department_name": q.get("department_name"),
                        "doctor_name": q.get("doctor_name"),
                        "priority_reason": q.get("priority_reason", ""),
                        "queue_status": q.get("queue_status"),
                    }
                    for q in emergency_raw
                ],
            }
        else:
            emergency_section = {
                "authorized": False,
                "count": None,
                "cases": [],
                "notice": "Emergency-priority queue details are restricted to clinical & supervisory roles.",
            }

        return {
            "scope": {"date_range": rng, "start_date": s_d.isoformat(), "end_date": e_d.isoformat()},
            "current_queue_size": len(waiting_entries),
            "total_queue_entries": len(qs),
            "avg_waiting_minutes": round(sum(wait_samples) / len(wait_samples), 1) if wait_samples else None,
            "wait_time_data_status": "Measured from check-in to call timestamps" if wait_samples else "Insufficient data",
            "queue_completion_rate": _safe_pct(len(completed_entries), len(finished_or_active)),
            "waiting_by_department": [{"department": k, "waiting": v} for k, v in sorted(by_dept_map.items(), key=lambda x: x[1], reverse=True)],
            "waiting_by_doctor": [{"doctor": k, "waiting": v} for k, v in sorted(by_doc_map.items(), key=lambda x: x[1], reverse=True)],
            "longest_waiting_patients": longest_waiting[:8],
            "peak_queue_hours": [{"hour": f"{h:02d}:00", "entries": c} for h, c in sorted(hour_buckets.items())],
            "emergency_priority": emergency_section,
        }

    # --- 5. FINANCIAL ANALYTICS (ADMIN ONLY) ---
    def get_financial_analytics(
        self,
        date_range: str = "30d",
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        department_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        s_d, e_d, _, _, rng = _resolve_date_window(date_range, start_date, end_date)
        src = self._fetch_all_sources()

        apts_by_id = {a["id"]: a for a in src["appointments"]}
        pats_by_id = {p["id"]: p for p in src["patients"]}
        dept_name_filter = src["departments_map"].get(department_id, {}).get("department_name") if department_id else None

        filtered_bills: List[Dict[str, Any]] = []
        for b in src["bills"]:
            if not _in_date_window(b.get("created_at") or b.get("updated_at"), s_d, e_d):
                continue
            apt = apts_by_id.get(b.get("appointment_id") or "")
            pat = pats_by_id.get(b.get("patient_id") or "")
            dept_name = (apt or {}).get("department") or (pat or {}).get("primary_department") or "General"
            if dept_name_filter and dept_name != dept_name_filter:
                continue
            filtered_bills.append({**b, "_department": dept_name})

        total_billed = round(sum(float(b.get("total_amount") or 0.0) for b in filtered_bills), 2)
        payments_received = round(sum(float(b.get("amount_paid") or 0.0) for b in filtered_bills), 2)
        outstanding = round(sum(float(b.get("outstanding_amount") or 0.0) for b in filtered_bills), 2)
        partially_paid = sum(1 for b in filtered_bills if b.get("payment_status") == "Partially Paid")
        failed_payments = sum(1 for b in filtered_bills if b.get("payment_status") == "Payment Failed")
        refunds = [b for b in filtered_bills if b.get("payment_status") in ("Refund Initiated", "Refund Completed")]
        paid_bills = sum(1 for b in filtered_bills if b.get("payment_status") == "Paid")

        by_date: Dict[str, Dict[str, float]] = {}
        by_dept: Dict[str, Dict[str, Any]] = {}
        for b in filtered_bills:
            dt = str(b.get("created_at") or b.get("updated_at") or "")[:10]
            tot = float(b.get("total_amount") or 0.0)
            paid = float(b.get("amount_paid") or 0.0)
            due = float(b.get("outstanding_amount") or 0.0)
            if dt:
                row_d = by_date.setdefault(dt, {"billed": 0.0, "received": 0.0})
                row_d["billed"] = round(row_d["billed"] + tot, 2)
                row_d["received"] = round(row_d["received"] + paid, 2)

            dn = b["_department"]
            row_dp = by_dept.setdefault(
                dn,
                {"department": dn, "bills_count": 0, "total_billed": 0.0, "payments_received": 0.0, "outstanding": 0.0},
            )
            row_dp["bills_count"] += 1
            row_dp["total_billed"] = round(row_dp["total_billed"] + tot, 2)
            row_dp["payments_received"] = round(row_dp["payments_received"] + paid, 2)
            row_dp["outstanding"] = round(row_dp["outstanding"] + due, 2)

        return {
            "scope": {"date_range": rng, "start_date": s_d.isoformat(), "end_date": e_d.isoformat()},
            "total_bills_generated": len(filtered_bills),
            "total_amount_billed": total_billed,
            "payments_received": payments_received,
            "outstanding_payments": outstanding,
            "partially_paid_bills": partially_paid,
            "failed_payments": failed_payments,
            "refunds_count": len(refunds),
            "refunds_amount": round(sum(float(r.get("total_amount") or 0.0) for r in refunds), 2),
            "payment_completion_rate": _safe_pct(paid_bills, len(filtered_bills)),
            "revenue_trends_by_date": [
                {"date": dt, **vals} for dt, vals in sorted(by_date.items())
            ],
            "department_billing_summary": sorted(by_dept.values(), key=lambda x: x["total_billed"], reverse=True),
            "billing_data_disclaimer": "Recorded administrative billing data only — not verified bank settlements. No cardholder numbers or CVV are stored.",
        }

    # --- 6. PATIENT FLOW ANALYTICS (12 STAGES) ---
    def get_patient_flow_analytics(
        self,
        date_range: str = "30d",
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        department_id: Optional[str] = None,
        src: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        s_d, e_d, _, _, rng = _resolve_date_window(date_range, start_date, end_date)
        src = src or self._fetch_all_sources()

        dept_name = src["departments_map"].get(department_id, {}).get("department_name") if department_id else None
        journeys = [
            j
            for j in src["journeys"]
            if _in_date_window(j.get("updated_at") or j.get("created_at"), s_d, e_d)
            and (not dept_name or j.get("department") == dept_name)
        ]

        total_j = len(journeys)
        stage_rows: List[Dict[str, Any]] = []
        active_stage_counts: Dict[str, int] = {}

        for st in ADVANCED_STAGE_DEFS:
            sid = st["id"]
            order = st["order"]
            reached_count = 0
            currently_at_count = 0
            completed_count = 0

            for j in journeys:
                s12 = j.get("stages_12") or []
                matched = next((x for x in s12 if x.get("id") == sid), None)
                if matched:
                    status_val = matched.get("status")
                    if status_val == "completed":
                        completed_count += 1
                        reached_count += 1
                    elif status_val in ("active", "escalated"):
                        currently_at_count += 1
                        reached_count += 1
                elif j.get("detailed_stage") == sid:
                    currently_at_count += 1
                    reached_count += 1

            active_stage_counts[st["label"]] = currently_at_count
            stage_rows.append(
                {
                    "stage_id": sid,
                    "order": order,
                    "label": st["label"],
                    "reached_count": reached_count,
                    "currently_active_count": currently_at_count,
                    "completed_count": completed_count,
                    "reach_rate_percent": _safe_pct(reached_count, total_j) or 0.0,
                }
            )

        bottleneck_candidates = [r for r in stage_rows if r["stage_id"] != "journey_completed" and r["currently_active_count"] > 0]
        bottleneck = max(bottleneck_candidates, key=lambda r: r["currently_active_count"]) if bottleneck_candidates else None

        return {
            "scope": {"date_range": rng, "start_date": s_d.isoformat(), "end_date": e_d.isoformat()},
            "total_journeys": total_j,
            "stages": stage_rows,
            "bottleneck": (
                {
                    "stage_id": bottleneck["stage_id"],
                    "label": bottleneck["label"],
                    "active_patients": bottleneck["currently_active_count"],
                    "summary": f"{bottleneck['label']} currently holds the largest active queue ({bottleneck['currently_active_count']} patients).",
                }
                if bottleneck
                else {
                    "stage_id": None,
                    "label": "None detected",
                    "active_patients": 0,
                    "summary": "Insufficient active stage data to identify a bottleneck.",
                }
            ),
        }

    # --- 7. AI-POWERED OPERATIONAL INSIGHTS (STRICTLY DE-IDENTIFIED AGGREGATES) ---
    def get_ai_operational_insights(
        self,
        date_range: str = "7d",
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        department_id: Optional[str] = None,
        doctor_id: Optional[str] = None,
        force_refresh: bool = False,
    ) -> Dict[str, Any]:
        src = self._fetch_all_sources()
        ov = self.get_hospital_overview(date_range, start_date, end_date, department_id, doctor_id, actor_role="admin", src=src)
        dept = self.get_department_analytics(date_range, start_date, end_date, department_id, src=src)
        queue = self.get_queue_analytics(date_range, start_date, end_date, department_id, doctor_id, include_emergency_cases=True, src=src)
        flow = self.get_patient_flow_analytics(date_range, start_date, end_date, department_id, src=src)

        scope_label = f"{ov['scope']['start_date']} to {ov['scope']['end_date']} ({ov['scope']['date_range']})"
        m = ov["metrics"]

        # Grounded verified operational facts (no PHI, no clinical advice)
        verified_facts: List[Dict[str, Any]] = []
        top_dept = max(dept["departments"], key=lambda d: d["total_appointments"]) if dept["departments"] else None
        if top_dept and top_dept["total_appointments"] > 0:
            verified_facts.append(
                {
                    "title": "Highest Department Appointment Volume",
                    "statement": f"{top_dept['department_name']} recorded {top_dept['total_appointments']} scheduled appointments ({top_dept['workload_percent']}% workload).",
                    "underlying_metric": f"{top_dept['department_name']}: {top_dept['total_appointments']} appointments",
                    "date_range": scope_label,
                    "source": "Verified Operational Fact",
                }
            )
        if m["pending_followups"] > 0:
            verified_facts.append(
                {
                    "title": "Pending Follow-Up Visits",
                    "statement": f"{m['pending_followups']} follow-up appointments remain pending completion or attendance.",
                    "underlying_metric": f"pending_followups = {m['pending_followups']}",
                    "date_range": scope_label,
                    "source": "Verified Operational Fact",
                }
            )
        if queue["avg_waiting_minutes"] is not None:
            verified_facts.append(
                {
                    "title": "Measured Queue Waiting Time",
                    "statement": f"Average measured waiting time from arrival/queue entry to call is {queue['avg_waiting_minutes']} minutes.",
                    "underlying_metric": f"avg_waiting_minutes = {queue['avg_waiting_minutes']} min",
                    "date_range": scope_label,
                    "source": "Verified Operational Fact",
                }
            )
        if flow["bottleneck"]["active_patients"] > 0:
            verified_facts.append(
                {
                    "title": "Current Patient Flow Concentration",
                    "statement": flow["bottleneck"]["summary"],
                    "underlying_metric": f"stage = {flow['bottleneck']['label']} ({flow['bottleneck']['active_patients']} active)",
                    "date_range": scope_label,
                    "source": "Verified Operational Fact",
                }
            )

        # De-identified aggregate payload sent to Gemini (ZERO patient names, MRNs, phones, emails, DOBs)
        aggregated_summary = {
            "date_range": scope_label,
            "metrics": m,
            "comparisons": ov["comparisons"],
            "departments": [
                {
                    "name": d["department_name"],
                    "appointments": d["total_appointments"],
                    "waiting": d["patients_waiting"],
                    "cancellation_rate": d["cancellation_rate"],
                    "workload_percent": d["workload_percent"],
                    "peak_hour": d["peak_hour_label"],
                }
                for d in dept["departments"]
            ],
            "queue": {
                "current_queue_size": queue["current_queue_size"],
                "avg_waiting_minutes": queue["avg_waiting_minutes"],
                "wait_data_status": queue["wait_time_data_status"],
                "queue_completion_rate": queue["queue_completion_rate"],
                "peak_queue_hours": queue["peak_queue_hours"],
            },
            "patient_flow_bottleneck": flow["bottleneck"],
        }

        ai_suggestions: List[Dict[str, Any]] = []
        gemini_used = False
        gemini_status = "deterministic_fallback"

        if self.settings.is_gemini_configured:
            try:
                client = genai.Client(
                    api_key=self.settings.gemini_api_key,
                    http_options={"timeout": 8},
                )
                prompt = (
                    "You are a hospital operations analyst assistant. Based ONLY on the following aggregated, "
                    "non-patient-identifiable hospital metrics JSON, return up to 4 concise operational suggestions "
                    "in JSON array format: [{\"title\": ..., \"suggestion\": ..., \"underlying_metric\": ...}].\n"
                    "STRICT RULES:\n"
                    "1. ONLY reference exact numbers and fields present in the JSON.\n"
                    "2. NEVER invent numbers, percentages, or trends if data is missing or zero.\n"
                    "3. NEVER provide medical diagnosis, treatment advice, or clinical recommendations.\n"
                    "4. Focus strictly on hospital administration: staffing, peak hours, follow-ups, queue flow, cancellations.\n"
                    f"AGGREGATED_METRICS:\n{json.dumps(aggregated_summary)}"
                )
                resp = None
                last_exc: Optional[Exception] = None
                for model_name in ("gemini-3.1-flash-lite",):
                    try:
                        resp = client.models.generate_content(
                            model=model_name,
                            contents=prompt,
                        )
                        break
                    except Exception as model_exc:
                        last_exc = model_exc
                if resp is None and last_exc is not None:
                    raise last_exc
                raw_text = (getattr(resp, "text", None) or "").strip()
                m_json = re.search(r"\[[\s\S]*\]", raw_text)
                if m_json:
                    parsed = json.loads(m_json.group(0))
                    if isinstance(parsed, list):
                        for item in parsed[:4]:
                            if isinstance(item, dict) and item.get("suggestion"):
                                ai_suggestions.append(
                                    {
                                        "title": str(item.get("title") or "Operational Suggestion"),
                                        "statement": str(item.get("suggestion")),
                                        "underlying_metric": str(item.get("underlying_metric") or "Aggregated hospital metrics"),
                                        "date_range": scope_label,
                                        "source": "AI-Generated Operational Suggestion (Gemini)",
                                    }
                                )
                        gemini_used = len(ai_suggestions) > 0
                        if gemini_used:
                            gemini_status = "gemini_generated"
            except Exception as exc:
                logger.warning("Gemini operational insight generation failed cleanly: %s", exc)
                gemini_status = "gemini_error_fallback"

        if not ai_suggestions:
            # Deterministic grounded suggestions without fabricating data
            if dept["peak_visiting_hours"]:
                pk = max(dept["peak_visiting_hours"], key=lambda h: h["visits"])
                ai_suggestions.append(
                    {
                        "title": "Peak Hour Reception Staffing",
                        "statement": f"Peak scheduled visit volume occurs around {pk['hour']} ({pk['visits']} visits); prioritize check-in desk coverage during this hour.",
                        "underlying_metric": f"peak_hour = {pk['hour']} ({pk['visits']} visits)",
                        "date_range": scope_label,
                        "source": "Deterministic Operational Suggestion",
                    }
                )
            if m["pending_followups"] > 0:
                ai_suggestions.append(
                    {
                        "title": "Follow-Up Outreach Queue",
                        "statement": f"Review the {m['pending_followups']} pending follow-up appointments to reduce missed care continuity.",
                        "underlying_metric": f"pending_followups = {m['pending_followups']}",
                        "date_range": scope_label,
                        "source": "Deterministic Operational Suggestion",
                    }
                )
            if not ai_suggestions:
                ai_suggestions.append(
                    {
                        "title": "Insufficient Period Activity",
                        "statement": "No significant operational bottlenecks or staffing alerts triggered for the selected date range.",
                        "underlying_metric": f"appointments_in_period = {m['appointments_in_period']}",
                        "date_range": scope_label,
                        "source": "Deterministic Operational Suggestion",
                    }
                )

        return {
            "scope": ov["scope"],
            "gemini_used": gemini_used,
            "generation_mode": gemini_status,
            "refreshed": force_refresh,
            "phi_excluded": True,
            "clinical_advice_excluded": True,
            "verified_facts": verified_facts,
            "ai_suggestions": ai_suggestions,
            "generated_at": utc_now_iso(),
        }

    # --- 8. REPORTS & EXPORTS (CSV & PDF, ZERO PHI) ---
    def build_report_export(
        self,
        report_type: str,
        export_format: str,
        date_range: str = "7d",
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        department_id: Optional[str] = None,
        doctor_id: Optional[str] = None,
        actor_role: str = "admin",
    ) -> Tuple[bytes, str, str]:
        rt = (report_type or "overview").strip().lower()
        fmt = (export_format or "csv").strip().lower()
        if fmt not in ("csv", "pdf"):
            raise HTTPException(status_code=400, detail="Unsupported export format. Use 'csv' or 'pdf'.")

        ov = self.get_hospital_overview(date_range, start_date, end_date, department_id, doctor_id, actor_role)
        scope = ov["scope"]
        scope_sub = f"Period: {scope['start_date']} to {scope['end_date']} ({scope['date_range']}) | Role: {actor_role} | De-identified Operational Export"

        summary_pairs: List[Tuple[str, str]] = []
        headers: List[str] = []
        rows: List[List[str]] = []

        if rt == "billing":
            fin = self.get_financial_analytics(date_range, start_date, end_date, department_id)
            title = "MediFlow AI — Billing & Financial Summary Report"
            summary_pairs = [
                ("Total Bills Generated", str(fin["total_bills_generated"])),
                ("Total Amount Billed", f"INR {fin['total_amount_billed']}"),
                ("Payments Received", f"INR {fin['payments_received']}"),
                ("Outstanding Payments", f"INR {fin['outstanding_payments']}"),
                ("Payment Completion Rate", f"{fin['payment_completion_rate'] or 0}%"),
            ]
            headers = ["Department", "Bills", "Total Billed", "Received", "Outstanding"]
            for d in fin["department_billing_summary"]:
                rows.append([d["department"], str(d["bills_count"]), str(d["total_billed"]), str(d["payments_received"]), str(d["outstanding"])])
        elif rt == "departments":
            dp = self.get_department_analytics(date_range, start_date, end_date, department_id)
            title = "MediFlow AI — Department Performance Report"
            headers = ["Department", "Total Apts", "Completed", "Waiting", "Cancelled", "Workload %", "Peak Hour"]
            for d in dp["departments"]:
                rows.append([
                    d["department_name"], str(d["total_appointments"]), str(d["consultations_completed"]),
                    str(d["patients_waiting"]), str(d["cancelled_appointments"]), f"{d['workload_percent']}%", d["peak_hour_label"],
                ])
        elif rt == "doctors":
            dr = self.get_doctor_performance(date_range, start_date, end_date, department_id, doctor_id)
            title = "MediFlow AI — Doctor Performance Report"
            headers = ["Doctor", "Department", "Scheduled", "Completed", "Cancelled", "No-Show", "Avg Wait", "Avg Consult"]
            for d in dr["doctors"]:
                rows.append([
                    d["doctor_name"], d["department_name"], str(d["appointments_scheduled"]), str(d["completed_consultations"]),
                    str(d["cancelled_appointments"]), str(d["no_show_count"]),
                    f"{d['avg_waiting_minutes']}m" if d["avg_waiting_minutes"] is not None else "Insufficient data",
                    f"{d['avg_consultation_minutes']}m" if d["avg_consultation_minutes"] is not None else "Insufficient data",
                ])
        elif rt == "queues":
            qa = self.get_queue_analytics(date_range, start_date, end_date, department_id, doctor_id, include_emergency_cases=(actor_role in ("admin", "supervisor", "doctor", "nurse")))
            title = "MediFlow AI — Queue & Waiting Time Report"
            summary_pairs = [
                ("Current Queue Size", str(qa["current_queue_size"])),
                ("Total Entries", str(qa["total_queue_entries"])),
                ("Average Wait (min)", str(qa["avg_waiting_minutes"]) if qa["avg_waiting_minutes"] is not None else "Insufficient data"),
                ("Queue Completion Rate", f"{qa['queue_completion_rate']}%" if qa["queue_completion_rate"] is not None else "Insufficient data"),
            ]
            headers = ["Token", "Department", "Doctor", "Priority", "Status", "Wait (min)"]
            for q in qa["longest_waiting_patients"]:
                rows.append([
                    str(q["token_number"]), str(q["department_name"]), str(q["doctor_name"]),
                    str(q["priority_level"]), str(q["queue_status"]), str(q["waiting_minutes"]),
                ])
        elif rt == "patient_flow":
            pf = self.get_patient_flow_analytics(date_range, start_date, end_date, department_id)
            title = "MediFlow AI — 12-Stage Patient Journey Flow Report"
            summary_pairs = [
                ("Tracked Journeys", str(pf["total_journeys"])),
                ("Bottleneck Stage", pf["bottleneck"]["label"]),
            ]
            headers = ["Order", "Stage", "Reached", "Currently Active", "Completed", "Reach %"]
            for s in pf["stages"]:
                rows.append([
                    str(s["order"]), s["label"], str(s["reached_count"]),
                    str(s["currently_active_count"]), str(s["completed_count"]), f"{s['reach_rate_percent']}%",
                ])
        elif rt == "appointments":
            s_d, e_d, _, _, _ = _resolve_date_window(date_range, start_date, end_date)
            apts = self._filter_appointments(self.apt_svc.list_appointments(), s_d, e_d, department_id, doctor_id)
            title = "MediFlow AI — De-Identified Appointments Report"
            headers = ["Appointment ID", "Date", "Time", "Department", "Doctor", "Visit Type", "Status", "Booked Via"]
            for a in apts:
                rows.append([
                    str(a["id"]), str(a["appointment_date"]), str(a["appointment_time"]),
                    str(a.get("department", "")), str(a.get("doctor_name", "")),
                    str(a.get("appointment_type", "")), str(a.get("appointment_status", "")),
                    str(a.get("booking_source", "")),
                ])
        else:
            title = "MediFlow AI — Hospital Operations Summary Report"
            m = ov["metrics"]
            summary_pairs = [
                ("Total Registered Patients", str(m["total_patients_registered"])),
                ("Patients Visiting Today", str(m["patients_visiting_today"])),
                ("Appointments In Period", str(m["appointments_in_period"])),
                ("Confirmed / Completed", f"{m['confirmed_appointments']} / {m['completed_appointments']}"),
                ("Cancelled / No-Show", f"{m['cancelled_appointments']} / {m['no_show_appointments']}"),
                ("Active Journeys", str(m["active_patient_journeys"])),
                ("Checked In / Waiting", f"{m['patients_checked_in']} / {m['patients_waiting_for_consultation']}"),
                ("Pending Follow-Ups", str(m["pending_followups"])),
            ]
            headers = ["Metric", "Value"]
            rows = [[k.replace("_", " ").title(), str(v)] for k, v in m.items()]

        filename = f"mediflow-{rt}-{scope['start_date']}-to-{scope['end_date']}.{fmt}"
        if fmt == "csv":
            buf = io.StringIO()
            w = csv.writer(buf)
            if summary_pairs:
                w.writerow(["Summary Metric", "Value"])
                for k, v in summary_pairs:
                    w.writerow([k, v])
                w.writerow([])
            w.writerow(headers)
            for r in rows:
                w.writerow(r)
            return buf.getvalue().encode("utf-8"), "text/csv; charset=utf-8", filename

        pdf_bytes = build_operational_pdf(
            title=title,
            subtitle=scope_sub,
            summary_pairs=summary_pairs,
            table_headers=headers,
            table_rows=rows,
            footer_note="Generated from MediFlow AI live operational records. Patient-identifiable PHI excluded.",
        )
        return pdf_bytes, "application/pdf", filename
