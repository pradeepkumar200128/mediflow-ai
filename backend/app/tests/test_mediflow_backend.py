import pytest
from fastapi.testclient import TestClient

from app.database import DatabaseManager, get_db
from app.main import create_app


@pytest.fixture()
def client():
    test_db = DatabaseManager(sqlite_path=":memory:")
    app = create_app()
    app.dependency_overrides[get_db] = lambda: test_db
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


STAFF_HEADERS = {"x-demo-role": "supervisor", "x-demo-user-id": "staff-sup-1"}
RECEPTIONIST_HEADERS = {"x-demo-role": "receptionist", "x-demo-user-id": "staff-rec-1"}
NURSE_HEADERS = {"x-demo-role": "nurse", "x-demo-user-id": "staff-nur-1"}
PATIENT_101_HEADERS = {
    "x-demo-role": "patient",
    "x-demo-user-id": "user-pat-101",
    "x-demo-patient-id": "pat-101",
}


def test_1_2_3_patient_registration_edit_search_and_verify(client: TestClient):
    # 1. Patient registration
    create_res = client.post(
        "/api/v1/patients",
        headers=RECEPTIONIST_HEADERS,
        json={
            "full_name": "Elena Vasquez",
            "date_of_birth": "1986-03-21",
            "gender": "Female",
            "phone": "+1 (415) 555-0144",
            "email": "elena.vasquez@example.org",
            "preferred_language": "Spanish",
            "primary_department": "Cardiology",
        },
    )
    assert create_res.status_code == 201
    created = create_res.json()
    assert created["full_name"] == "Elena Vasquez"
    assert created["patient_code"].startswith("MRN-")
    patient_id = created["id"]

    # 2. Patient editing
    patch_res = client.patch(
        f"/api/v1/patients/{patient_id}",
        headers=RECEPTIONIST_HEADERS,
        json={"phone": "+1 (415) 555-9999", "insurance_provider": "Blue Shield Gold"},
    )
    assert patch_res.status_code == 200
    assert patch_res.json()["phone"] == "+1 (415) 555-9999"

    # Verify patient
    verify_res = client.post(
        f"/api/v1/patients/{patient_id}/verify",
        headers=RECEPTIONIST_HEADERS,
        json={"verification_status": "Verified"},
    )
    assert verify_res.status_code == 200
    assert verify_res.json()["verification_status"] == "Verified"

    # 3. Patient search & detail retrieval
    search_res = client.get("/api/v1/patients?search=Vasquez", headers=STAFF_HEADERS)
    assert search_res.status_code == 200
    assert any(p["id"] == patient_id for p in search_res.json())

    detail_res = client.get(f"/api/v1/patients/{patient_id}", headers=STAFF_HEADERS)
    assert detail_res.status_code == 200
    assert "appointments" in detail_res.json()
    assert "conversations" in detail_res.json()
    assert "journeys" in detail_res.json()


def test_4_5_6_7_8_appointment_workflow_and_double_booking_prevention(client: TestClient):
    target_date = "2026-12-10"

    # 5. Check doctor availability
    avail_res = client.get(
        f"/api/v1/appointments/availability/doc-1?date={target_date}",
        headers=RECEPTIONIST_HEADERS,
    )
    assert avail_res.status_code == 200
    assert "09:30 AM" in avail_res.json()["available_slots"]

    # Check department availability
    dept_avail = client.get(
        f"/api/v1/departments/dept-card/availability?date={target_date}",
        headers=RECEPTIONIST_HEADERS,
    )
    assert dept_avail.status_code == 200
    assert len(dept_avail.json()["doctors"]) >= 1

    # 4. Book appointment (transactional: appointment + journey + event + notification + audit)
    book_res = client.post(
        "/api/v1/appointments",
        headers=RECEPTIONIST_HEADERS,
        json={
            "patient_id": "pat-101",
            "doctor_id": "doc-1",
            "appointment_date": target_date,
            "appointment_time": "09:30 AM",
            "appointment_type": "Follow-Up",
            "booking_source": "Front Desk",
            "notes": "Stress echo follow-up",
        },
    )
    assert book_res.status_code == 201
    apt_id = book_res.json()["id"]

    # Verify availability now excludes 09:30 AM
    avail_after = client.get(
        f"/api/v1/appointments/availability/doc-1?date={target_date}",
        headers=RECEPTIONIST_HEADERS,
    )
    assert "09:30 AM" not in avail_after.json()["available_slots"]

    # 6. Double-booking prevention (same doctor, date, time -> 409 Conflict)
    dup_res = client.post(
        "/api/v1/appointments",
        headers=RECEPTIONIST_HEADERS,
        json={
            "patient_id": "pat-103",
            "doctor_id": "doc-1",
            "appointment_date": target_date,
            "appointment_time": "09:30 AM",
            "appointment_type": "New Consultation",
            "booking_source": "MediFlow Voice AI",
        },
    )
    assert dup_res.status_code == 409

    # 7. Reschedule appointment
    resched_res = client.patch(
        f"/api/v1/appointments/{apt_id}/reschedule",
        headers=RECEPTIONIST_HEADERS,
        json={"appointment_date": target_date, "appointment_time": "11:00 AM", "notes": "Moved to 11 AM"},
    )
    assert resched_res.status_code == 200
    assert resched_res.json()["appointment_status"] == "rescheduled"
    assert resched_res.json()["appointment_time"] == "11:00 AM"

    # 8. Cancel appointment & confirm slot frees up
    cancel_res = client.patch(
        f"/api/v1/appointments/{apt_id}/status",
        headers=RECEPTIONIST_HEADERS,
        json={"appointment_status": "cancelled"},
    )
    assert cancel_res.status_code == 200
    assert cancel_res.json()["appointment_status"] == "cancelled"

    avail_freed = client.get(
        f"/api/v1/appointments/availability/doc-1?date={target_date}",
        headers=RECEPTIONIST_HEADERS,
    )
    assert "11:00 AM" in avail_freed.json()["available_slots"]


def test_9_journey_state_machine_and_invalid_transition_guard(client: TestClient):
    # jrn-1 starts at pre_visit
    valid_res = client.post(
        "/api/v1/journeys/jrn-1/transition",
        headers=STAFF_HEADERS,
        json={"target_stage": "hospital_checkin", "notes": "Checked in at kiosk"},
    )
    assert valid_res.status_code == 200
    assert valid_res.json()["current_stage"] == "hospital_checkin"

    # Invalid jump: hospital_checkin -> billing_reports (skipping consultation) must fail with 400
    invalid_res = client.post(
        "/api/v1/journeys/jrn-1/transition",
        headers=STAFF_HEADERS,
        json={"target_stage": "billing_reports"},
    )
    assert invalid_res.status_code == 400


def test_10_conversation_memory_and_anonymous_isolation(client: TestClient):
    # Start anonymous conversation
    conv_res = client.post(
        "/api/v1/conversations",
        headers=RECEPTIONIST_HEADERS,
        json={"language": "English", "intent": "Appointment Inquiry"},
    )
    assert conv_res.status_code == 201
    conv_id = conv_res.json()["id"]
    assert conv_res.json()["identity_verified"] in (0, False)

    # Append messages
    m1 = client.post(
        f"/api/v1/conversations/{conv_id}/messages",
        headers=RECEPTIONIST_HEADERS,
        json={"speaker": "patient", "message_content": "Hello, I want to check my Cardiology visit."},
    )
    assert m1.status_code == 201

    # Patient 101 cannot view unverified/anonymous conversation
    denied = client.get(f"/api/v1/conversations/{conv_id}", headers=PATIENT_101_HEADERS)
    assert denied.status_code == 403

    # Verify & link caller to pat-101
    link_res = client.post(
        f"/api/v1/conversations/{conv_id}/verify-link",
        headers=RECEPTIONIST_HEADERS,
        json={"patient_id": "pat-101"},
    )
    assert link_res.status_code == 200
    assert link_res.json()["conversation"]["patient_id"] == "pat-101"

    # Now pat-101 can retrieve their own verified conversation
    allowed = client.get(f"/api/v1/conversations/{conv_id}", headers=PATIENT_101_HEADERS)
    assert allowed.status_code == 200
    assert len(allowed.json()["messages"]) == 1

    # End conversation with summary
    end_res = client.post(
        f"/api/v1/conversations/{conv_id}/end",
        headers=RECEPTIONIST_HEADERS,
        json={"summary": "Confirmed Cardiology follow-up details.", "status": "completed"},
    )
    assert end_res.status_code == 200
    assert end_res.json()["conversation_status"] == "completed"


def test_11_12_deterministic_safety_engine_and_escalation_lifecycle(client: TestClient):
    # Deterministic safety rule evaluation (zero LLM dependency)
    eval_res = client.post(
        "/api/v1/escalations/evaluate",
        headers=RECEPTIONIST_HEADERS,
        json={
            "utterance": "I suddenly have chest pain and shortness of breath",
            "patient_id": "pat-102",
        },
    )
    assert eval_res.status_code == 200
    body = eval_res.json()
    assert body["is_emergency"] is True
    assert body["urgency_level"] == "Critical"
    assert "911" in body["safe_directive"]
    esc_id = body["escalation"]["id"]

    # 12. Nurse acknowledges escalation
    ack_res = client.post(
        f"/api/v1/escalations/{esc_id}/acknowledge",
        headers=NURSE_HEADERS,
        json={"assigned_staff_name": "Nurse K. Patel, RN"},
    )
    assert ack_res.status_code == 200
    assert ack_res.json()["escalation_status"] == "Acknowledged"

    # Resolve escalation
    res_out = client.post(
        f"/api/v1/escalations/{esc_id}/resolve",
        headers=NURSE_HEADERS,
        json={"resolution_notes": "Patient transferred to ED triage nurse."},
    )
    assert res_out.status_code == 200
    assert res_out.json()["escalation_status"] == "Resolved"


def test_13_role_based_access_restrictions(client: TestClient):
    # Patient 101 cannot view Patient 102's profile or conversations
    assert client.get("/api/v1/patients/pat-102", headers=PATIENT_101_HEADERS).status_code == 403
    assert client.get("/api/v1/conversations/patient/pat-102", headers=PATIENT_101_HEADERS).status_code == 403

    # Patient cannot access staff escalations or create patients
    assert client.get("/api/v1/escalations", headers=PATIENT_101_HEADERS).status_code == 403
    assert (
        client.post(
            "/api/v1/patients",
            headers=PATIENT_101_HEADERS,
            json={
                "full_name": "Unauthorized",
                "date_of_birth": "1990-01-01",
                "gender": "Male",
                "phone": "1234567",
            },
        ).status_code
        == 403
    )

    # Receptionist cannot upload knowledge base policies (admin/supervisor only)
    kb_denied = client.post(
        "/api/v1/knowledge/documents",
        headers=RECEPTIONIST_HEADERS,
        json={"title": "Test", "document_name": "test.pdf", "document_type": "PDF"},
    )
    assert kb_denied.status_code == 403


def test_14_15_dashboard_statistics_and_audit_trail(client: TestClient):
    dash_res = client.get("/api/v1/dashboard/overview", headers=STAFF_HEADERS)
    assert dash_res.status_code == 200
    stats = dash_res.json()
    assert stats["total_appointments"] >= 4
    assert "pending_escalations" in stats
    assert "journey_completion_rate" in stats
    assert len(stats["department_workload"]) >= 6

    audit_res = client.get("/api/v1/audit", headers=STAFF_HEADERS)
    assert audit_res.status_code == 200
    assert len(audit_res.json()) >= 1


def test_16_varied_shift_doctors_and_night_8pm_slots(client: TestClient):
    docs_res = client.get("/api/v1/doctors", headers=STAFF_HEADERS)
    assert docs_res.status_code == 200
    docs = docs_res.json()
    assert len(docs) >= 12

    # Evening/Night Clinic doctor (Dr. Vikramaditya Rao) must expose night slots up to 08:00 PM
    avail_res = client.get(
        "/api/v1/appointments/availability/doc-8?date=2026-12-18",
        headers=RECEPTIONIST_HEADERS,
    )
    assert avail_res.status_code == 200
    slots = avail_res.json()["available_slots"]
    assert "04:00 PM" in slots
    assert "06:30 PM" in slots
    assert "07:30 PM" in slots
    assert "08:00 PM" in slots

    # Booking an 08:00 PM night slot succeeds and removes it from availability
    book_night = client.post(
        "/api/v1/appointments",
        headers=RECEPTIONIST_HEADERS,
        json={
            "patient_id": "pat-101",
            "doctor_id": "doc-8",
            "appointment_date": "2026-12-18",
            "appointment_time": "08:00 PM",
            "appointment_type": "Urgent Slot",
            "booking_source": "MediFlow Voice AI",
            "notes": "Night clinic consultation",
        },
    )
    assert book_night.status_code == 201
    avail_after = client.get(
        "/api/v1/appointments/availability/doc-8?date=2026-12-18",
        headers=RECEPTIONIST_HEADERS,
    ).json()["available_slots"]
    assert "08:00 PM" not in avail_after
