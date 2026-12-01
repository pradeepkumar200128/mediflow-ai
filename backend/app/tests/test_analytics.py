from datetime import date, timedelta
import pytest
from fastapi.testclient import TestClient

from app.database import DatabaseManager, get_db, today_date_iso
from app.main import create_app


@pytest.fixture()
def env():
    test_db = DatabaseManager(sqlite_path=":memory:")
    app = create_app()
    app.dependency_overrides[get_db] = lambda: test_db
    with TestClient(app) as client:
        yield test_db, client
    app.dependency_overrides.clear()


ADMIN = {"x-demo-role": "admin", "x-demo-user-id": "staff-adm-1"}
SUPERVISOR = {"x-demo-role": "supervisor", "x-demo-user-id": "staff-sup-1"}
RECEPTIONIST = {"x-demo-role": "receptionist", "x-demo-user-id": "staff-rec-1"}
DOCTOR = {"x-demo-role": "doctor", "x-demo-user-id": "staff-doc-1"}
NURSE = {"x-demo-role": "nurse", "x-demo-user-id": "staff-nur-1"}
PATIENT = {"x-demo-role": "patient", "x-demo-user-id": "user-pat-1", "x-demo-patient-id": "pat-101"}


def test_1_2_3_4_overview_filters_and_previous_period_comparisons(env):
    _, client = env

    ov_today = client.get("/api/v1/analytics/overview?date_range=today", headers=ADMIN)
    assert ov_today.status_code == 200
    data = ov_today.json()
    m = data["metrics"]
    assert m["total_patients_registered"] == 6
    assert m["appointments_scheduled_today"] == 4
    assert m["appointments_in_period"] == 4
    assert data["comparisons"]["appointments_in_period"]["sufficient_data"] is False
    assert data["comparisons"]["appointments_in_period"]["label"] == "Insufficient historical data"

    # Department filter narrows to Cardiology (pat-101 / apt-1001)
    ov_card = client.get("/api/v1/analytics/overview?date_range=today&department_id=dept-card", headers=ADMIN).json()
    assert ov_card["metrics"]["appointments_in_period"] == 1
    assert ov_card["metrics"]["total_patients_registered"] == 1

    # Doctor filter narrows to doc-3 (Ortho / apt-1002)
    ov_doc = client.get("/api/v1/analytics/overview?date_range=today&doctor_id=doc-3", headers=ADMIN).json()
    assert ov_doc["metrics"]["appointments_in_period"] == 1

    # Empty custom date range returns zeros cleanly with no fabricated counts
    empty_ov = client.get(
        "/api/v1/analytics/overview?date_range=custom&start_date=2099-01-01&end_date=2099-01-07",
        headers=ADMIN,
    )
    assert empty_ov.status_code == 200
    assert empty_ov.json()["metrics"]["appointments_in_period"] == 0
    assert empty_ov.json()["metrics"]["patients_checked_in"] == 0


def test_5_6_doctor_performance_and_queue_real_timestamps(env):
    test_db, client = env

    # Seeded queue q-101 has no called_at/completed_at yet -> must say "Insufficient data", never fake minutes
    docs_before = client.get("/api/v1/analytics/doctors?date_range=today", headers=ADMIN).json()["doctors"]
    doc3 = next(d for d in docs_before if d["doctor_id"] == "doc-3")
    assert doc3["appointments_scheduled"] == 1
    assert doc3["avg_waiting_minutes"] is None
    assert doc3["waiting_data_status"] == "Insufficient data"
    assert doc3["avg_consultation_minutes"] is None
    assert doc3["consultation_data_status"] == "Insufficient data"

    # Update real timestamps on q-101 + chk-101 via consultation lifecycle -> real averages appear
    with test_db.transaction() as tx:
        tx.execute(
            """
            UPDATE patient_checkins
            SET arrival_time = '2026-11-30T09:00:00+00:00'
            WHERE id = 'chk-101'
            """
        )
        tx.execute(
            """
            UPDATE queue_entries
            SET created_at = '2026-11-30T09:00:00+00:00',
                called_at = '2026-11-30T09:12:00+00:00',
                consultation_started_at = '2026-11-30T09:15:00+00:00',
                completed_at = '2026-11-30T09:35:00+00:00',
                queue_status = 'completed'
            WHERE id = 'q-101'
            """
        )

    docs_after = client.get("/api/v1/analytics/doctors?date_range=7d", headers=DOCTOR).json()["doctors"]
    doc3_after = next(d for d in docs_after if d["doctor_id"] == "doc-3")
    assert doc3_after["avg_waiting_minutes"] == 12.0
    assert doc3_after["avg_consultation_minutes"] == 20.0

    # Queue analytics emergency priority visibility: authorized for Nurse/Admin, restricted for Receptionist
    qa_admin = client.get("/api/v1/analytics/queues?date_range=7d", headers=ADMIN).json()
    assert qa_admin["avg_waiting_minutes"] == 12.0
    assert qa_admin["emergency_priority"]["authorized"] is True

    qa_rec = client.get("/api/v1/analytics/queues?date_range=7d", headers=RECEPTIONIST).json()
    assert qa_rec["emergency_priority"]["authorized"] is False
    assert qa_rec["emergency_priority"]["count"] is None


def test_7_8_departments_financial_and_12_stage_patient_flow(env):
    _, client = env

    # Departments & peak visiting hours
    dep = client.get("/api/v1/analytics/departments?date_range=7d", headers=SUPERVISOR)
    assert dep.status_code == 200
    assert len(dep.json()["departments"]) == 6
    assert len(dep.json()["peak_visiting_hours"]) >= 1

    # Financial analytics (Admin only) distinguishes billed (240 + 380 = 620) vs received (240 + 150 = 390) vs due (230)
    fin = client.get("/api/v1/analytics/financial?date_range=30d", headers=ADMIN)
    assert fin.status_code == 200
    fdata = fin.json()
    assert fdata["total_bills_generated"] == 2
    assert fdata["total_amount_billed"] == 620.0
    assert fdata["payments_received"] == 390.0
    assert fdata["outstanding_payments"] == 230.0
    assert fdata["partially_paid_bills"] == 1
    assert "not verified bank settlements" in fdata["billing_data_disclaimer"]

    # Patient Flow Funnel across all 12 stages
    pf = client.get("/api/v1/analytics/patient-flow?date_range=30d", headers=NURSE)
    assert pf.status_code == 200
    pf_data = pf.json()
    assert pf_data["total_journeys"] == 4
    assert len(pf_data["stages"]) == 12
    assert pf_data["bottleneck"]["active_patients"] >= 1


def test_9_10_11_12_ai_insights_rbac_and_csv_pdf_exports(env):
    _, client = env

    # AI Insights (Admin/Supervisor) excludes PHI and separates Verified Facts from AI/Deterministic Suggestions
    ins = client.post("/api/v1/analytics/ai-insights/refresh?date_range=7d", headers=SUPERVISOR)
    assert ins.status_code == 200
    idata = ins.json()
    assert idata["phi_excluded"] is True
    assert idata["clinical_advice_excluded"] is True
    assert len(idata["verified_facts"]) >= 1
    assert len(idata["ai_suggestions"]) >= 1
    serialized = str(idata)
    assert "Clara Morales" not in serialized
    assert "MRN-" not in serialized

    # Strict RBAC enforcement (backend 403)
    assert client.get("/api/v1/analytics/overview", headers=PATIENT).status_code == 403
    assert client.get("/api/v1/analytics/financial", headers=SUPERVISOR).status_code == 403
    assert client.get("/api/v1/analytics/financial", headers=RECEPTIONIST).status_code == 403
    assert client.get("/api/v1/analytics/financial", headers=DOCTOR).status_code == 403
    assert client.get("/api/v1/analytics/financial", headers=NURSE).status_code == 403
    assert client.get("/api/v1/analytics/doctors", headers=RECEPTIONIST).status_code == 403
    assert client.get("/api/v1/analytics/ai-insights", headers=DOCTOR).status_code == 403
    assert client.get("/api/v1/analytics/export?report_type=billing&export_format=csv", headers=SUPERVISOR).status_code == 403

    # De-identified CSV & PDF exports
    csv_res = client.get("/api/v1/analytics/export?report_type=appointments&export_format=csv&date_range=today", headers=RECEPTIONIST)
    assert csv_res.status_code == 200
    csv_text = csv_res.content.decode("utf-8")
    assert "Appointment ID,Date,Time,Department,Doctor" in csv_text
    assert "Clara Morales" not in csv_text
    assert "apt-1001" in csv_text

    pdf_res = client.get("/api/v1/analytics/export?report_type=billing&export_format=pdf&date_range=30d", headers=ADMIN)
    assert pdf_res.status_code == 200
    assert pdf_res.headers["content-type"] == "application/pdf"
    assert pdf_res.content.startswith(b"%PDF-1.4")
    assert b"%%EOF" in pdf_res.content[-32:]
