import pytest
from fastapi.testclient import TestClient

from app.database import DatabaseManager, get_db
from app.main import create_app
from app.voice.tools import HospitalVoiceToolbox, VoiceSessionContext


@pytest.fixture()
def env():
    test_db = DatabaseManager(sqlite_path=":memory:")
    app = create_app()
    app.dependency_overrides[get_db] = lambda: test_db
    with TestClient(app) as client:
        yield test_db, client
    app.dependency_overrides.clear()


SUPERVISOR = {"x-demo-role": "supervisor", "x-demo-user-id": "staff-sup-1"}
RECEPTIONIST = {"x-demo-role": "receptionist", "x-demo-user-id": "staff-rec-1"}
DOCTOR = {"x-demo-role": "doctor", "x-demo-user-id": "doc-staff-1"}
PATIENT_101 = {
    "x-demo-role": "patient",
    "x-demo-user-id": "user-pat-101",
    "x-demo-patient-id": "pat-101",
}


def test_1_2_3_smart_checkin_duplicate_prevention_and_correction(env):
    _, client = env

    # Search candidate by MRN / name
    sr = client.get("/api/v1/orchestration/checkins/search?q=Clara", headers=RECEPTIONIST)
    assert sr.status_code == 200
    rows = sr.json()
    assert any(r["id"] == "apt-1001" and r["already_checked_in"] is False for r in rows)

    # Receptionist completes digital check-in -> assigns queue token automatically
    res = client.post(
        "/api/v1/orchestration/checkins",
        headers=RECEPTIONIST,
        json={"appointment_id": "apt-1001", "auto_assign_queue": True, "notes": "Arrived at front desk"},
    )
    assert res.status_code == 201
    data = res.json()
    assert data["checkin"]["checkin_status"] == "Checked In"
    assert data["queue_entry"]["token_number"].startswith("CAR-")
    assert data["queue_entry"]["queue_position"] == 1
    chk_id = data["checkin"]["id"]

    # Duplicate check-in prevention (409)
    dup = client.post(
        "/api/v1/orchestration/checkins",
        headers=RECEPTIONIST,
        json={"appointment_id": "apt-1001"},
    )
    assert dup.status_code == 409

    # Receptionist cannot force Emergency priority escalation during check-in (403)
    bad_pri = client.post(
        "/api/v1/orchestration/checkins",
        headers=RECEPTIONIST,
        json={"appointment_id": "apt-1003", "priority_level": "Emergency", "priority_reason": "Attempt"},
    )
    assert bad_pri.status_code == 403

    # Receptionist check-in correction updates notes/doctor cleanly
    corr = client.patch(
        f"/api/v1/orchestration/checkins/{chk_id}",
        headers=RECEPTIONIST,
        json={"notes": "Corrected wheel-chair arrival assist noted"},
    )
    assert corr.status_code == 200
    assert "wheel-chair" in corr.json()["notes"]


def test_4_5_6_7_queue_tokens_position_call_next_consultation_and_priority_rbac(env):
    _, client = env

    # Register two additional appointments for Dr. Elena Rostova (doc-1) to verify multi-patient queue + priority ordering
    p2 = client.post(
        "/api/v1/patients",
        headers=RECEPTIONIST,
        json={
            "full_name": "Nadia Patel",
            "date_of_birth": "1982-06-15",
            "gender": "Female",
            "phone": "+1 (415) 555-7101",
            "primary_department": "Cardiology",
        },
    ).json()
    p3 = client.post(
        "/api/v1/patients",
        headers=RECEPTIONIST,
        json={
            "full_name": "Rohan Verma",
            "date_of_birth": "1974-12-01",
            "gender": "Male",
            "phone": "+1 (415) 555-7102",
            "primary_department": "Cardiology",
        },
    ).json()

    # Use future date so slots don't collide with seeded today slots
    apt_date = "2026-12-22"
    a2 = client.post(
        "/api/v1/appointments",
        headers=RECEPTIONIST,
        json={
            "patient_id": p2["id"],
            "doctor_id": "doc-1",
            "department_id": "dept-card",
            "appointment_date": apt_date,
            "appointment_time": "09:00 AM",
            "appointment_type": "New Consultation",
        },
    ).json()
    a3 = client.post(
        "/api/v1/appointments",
        headers=RECEPTIONIST,
        json={
            "patient_id": p3["id"],
            "doctor_id": "doc-1",
            "department_id": "dept-card",
            "appointment_date": apt_date,
            "appointment_time": "09:30 AM",
            "appointment_type": "Urgent Slot",
        },
    ).json()

    c2 = client.post(
        "/api/v1/orchestration/checkins",
        headers=RECEPTIONIST,
        json={"appointment_id": a2["id"], "auto_assign_queue": True},
    )
    assert c2.status_code == 201
    q2_id = c2.json()["queue_entry"]["id"]

    # Authorized doctor assigns Emergency priority to Rohan Verma -> moves ahead of Nadia Patel!
    c3 = client.post(
        "/api/v1/orchestration/checkins",
        headers=DOCTOR,
        json={
            "appointment_id": a3["id"],
            "auto_assign_queue": True,
            "priority_level": "Emergency",
            "priority_reason": "Acute symptomatic bradycardia",
        },
    )
    assert c3.status_code == 201
    q3_id = c3.json()["queue_entry"]["id"]

    q_list = client.get("/api/v1/orchestration/queues?doctor_id=doc-1", headers=DOCTOR).json()
    by_id = {q["id"]: q for q in q_list}
    assert by_id[q3_id]["queue_position"] == 1
    assert by_id[q3_id]["patients_ahead"] == 0
    assert by_id[q3_id]["wait_time_is_estimate"] is True
    assert by_id[q2_id]["queue_position"] == 2
    assert by_id[q2_id]["patients_ahead"] == 1
    assert by_id[q2_id]["estimated_wait_minutes"] == 30

    # Receptionist is forbidden from reassigning priority to Emergency (403), while Doctor can reassign
    forb = client.patch(
        f"/api/v1/orchestration/queues/{q2_id}/reassign",
        headers=RECEPTIONIST,
        json={"target_doctor_id": "doc-6", "priority_level": "Emergency", "priority_reason": "No auth"},
    )
    assert forb.status_code == 403

    # Call Next Patient calls Emergency patient Rohan (q3_id) first!
    called = client.post(
        "/api/v1/orchestration/queues/call-next",
        headers=DOCTOR,
        json={"doctor_id": "doc-1"},
    )
    assert called.status_code == 200
    assert called.json()["id"] == q3_id
    assert called.json()["queue_status"] == "called"

    # Consultation progression: in_consultation -> completed
    in_c = client.patch(
        f"/api/v1/orchestration/queues/{q3_id}/status",
        headers=DOCTOR,
        json={"queue_status": "in_consultation"},
    )
    assert in_c.status_code == 200
    assert in_c.json()["queue_status"] == "in_consultation"
    assert in_c.json()["consultation_started_at"] is not None

    done_c = client.patch(
        f"/api/v1/orchestration/queues/{q3_id}/status",
        headers=DOCTOR,
        json={"queue_status": "completed"},
    )
    assert done_c.status_code == 200
    assert done_c.json()["queue_status"] == "completed"
    assert done_c.json()["completed_at"] is not None


def test_8_9_billing_all_statuses_and_reports_confidential_upload(env):
    _, client = env

    # Test all 8 billing statuses + outstanding calculation (never collecting cardholder data)
    created = client.post(
        "/api/v1/orchestration/billing",
        headers=RECEPTIONIST,
        json={
            "patient_id": "pat-104",
            "total_amount": 2000.0,
            "amount_paid": 0.0,
            "payment_status": "Bill Pending",
            "transaction_reference": "REF-100",
        },
    )
    assert created.status_code == 201
    bill = created.json()
    assert bill["outstanding_amount"] == 2000.0
    bid = bill["id"]

    for st_val, paid, exp_due in [
        ("Bill Generated", 0.0, 2000.0),
        ("Payment Pending", 0.0, 2000.0),
        ("Partially Paid", 800.0, 1200.0),
        ("Payment Failed", 800.0, 1200.0),
        ("Paid", 2000.0, 0.0),
        ("Refund Initiated", 2000.0, 0.0),
        ("Refund Completed", 0.0, 2000.0),
    ]:
        up = client.patch(
            f"/api/v1/orchestration/billing/{bid}",
            headers=RECEPTIONIST,
            json={"payment_status": st_val, "amount_paid": paid, "transaction_reference": f"TXN-{st_val[:4]}"},
        )
        assert up.status_code == 200
        assert up.json()["payment_status"] == st_val
        assert up.json()["outstanding_amount"] == exp_due

    # Patient role cannot list all patients' bills or access another patient's bill (403)
    p_other = client.get("/api/v1/orchestration/billing?patient_id=pat-104", headers=PATIENT_101)
    assert p_other.status_code == 403

    # Test all 6 Lab Report statuses & document upload metadata
    rep = client.post(
        "/api/v1/orchestration/reports",
        headers=DOCTOR,
        json={
            "patient_id": "pat-101",
            "doctor_id": "doc-1",
            "test_name": "Holter 24h Rhythm Monitor",
            "report_status": "Test Requested",
        },
    )
    assert rep.status_code == 201
    rid = rep.json()["id"]
    assert rep.json()["confidential"] is True

    for rst in ["Sample Collection Pending", "Sample Collected", "Processing", "Report Ready", "Report Delivered"]:
        rup = client.patch(
            f"/api/v1/orchestration/reports/{rid}",
            headers=DOCTOR,
            json={
                "report_status": rst,
                "document_name": "holter_pat101.pdf" if rst in ("Report Ready", "Report Delivered") else None,
            },
        )
        assert rup.status_code == 200
        assert rup.json()["report_status"] == rst


def test_10_11_followups_12_stages_dashboards_and_gemini_voice_tools(env):
    test_db, client = env

    # 10. Follow-up scheduling integrated into appointments + categorized Upcoming/Overdue/Completed
    fu = client.post(
        "/api/v1/orchestration/followups",
        headers=RECEPTIONIST,
        json={
            "patient_id": "pat-101",
            "doctor_id": "doc-1",
            "follow_up_date": "2026-12-28",
            "follow_up_time": "11:00 AM",
            "notes": "Two-week echocardiogram check",
        },
    )
    assert fu.status_code == 201
    assert fu.json()["followup_category"] == "Upcoming"

    # 11. 12-stage journey transitions + live dashboards
    jrn = client.post(
        "/api/v1/journeys",
        headers=SUPERVISOR,
        json={"patient_id": "pat-106", "appointment_id": "apt-1004", "initial_stage": "appointment_confirmed"},
    )
    assert jrn.status_code == 201
    jdata = jrn.json()
    assert len(jdata["stages_12"]) == 12
    assert jdata["detailed_stage"] == "appointment_confirmed"
    jid = jdata["id"]

    tr = client.post(
        f"/api/v1/journeys/{jid}/transition",
        headers=SUPERVISOR,
        json={"target_stage": "pre_visit_preparation", "notes": "Sent blood draw prep guide"},
    )
    assert tr.status_code == 200
    assert tr.json()["detailed_stage"] == "pre_visit_preparation"
    assert tr.json()["previous_stage"] == "Appointment Confirmed"
    assert tr.json()["next_stage"] == "Hospital Arrival"

    # Live Staff Command Centre & Patient Dashboard
    ov = client.get("/api/v1/orchestration/staff-overview", headers=SUPERVISOR)
    assert ov.status_code == 200
    ov_json = ov.json()
    assert "journey_overview" in ov_json
    assert "queue_overview" in ov_json
    assert "billing_overview" in ov_json
    assert "reports_overview" in ov_json
    assert "followups_overview" in ov_json

    pdash = client.get("/api/v1/orchestration/patient-dashboard?patient_id=pat-101", headers=PATIENT_101)
    assert pdash.status_code == 200
    assert pdash.json()["patient"]["id"] == "pat-101"
    assert client.get("/api/v1/orchestration/patient-dashboard?patient_id=pat-103", headers=PATIENT_101).status_code == 403

    # Gemini Live Voice Receptionist Prompt 7 Tools (with identity verification gate)
    conv_res = client.post(
        "/api/v1/conversations",
        headers=SUPERVISOR,
        json={"patient_id": None, "language": "English", "department_context": "Cardiology"},
    )
    assert conv_res.status_code == 201
    ctx = VoiceSessionContext(conversation_id=conv_res.json()["id"])
    tb = HospitalVoiceToolbox(db=test_db, session_ctx=ctx)

    # Blocked before verification
    unauth = tb.get_queue_status("pat-101")
    assert unauth["verified"] is False

    # After verification: spoken arrival check-in, queue position, billing status, admin-only report status, follow-ups
    tb.verify_patient(patient_id="pat-101", date_of_birth="1978-04-14")
    chk = tb.complete_hospital_checkin(patient_id="pat-101")
    assert chk["checked_in"] is True
    assert chk["queue_token"].startswith("CAR-")

    qs = tb.get_queue_status(patient_id="pat-101")
    assert qs["has_active_queue"] is True
    assert qs["wait_time_is_estimate"] is True

    bs = tb.get_billing_status(patient_id="pat-101")
    assert bs["has_bills"] is True
    assert bs["count"] >= 1
    assert bs["bills"][0]["payment_status"] == "Paid"

    rs = tb.get_report_status(patient_id="pat-101")
    assert rs["has_reports"] is True
    assert rs["count"] >= 1
    assert "Do NOT interpret" in rs["instruction"]

    fs = tb.get_followup_status(patient_id="pat-101")
    assert fs["count"] >= 1
