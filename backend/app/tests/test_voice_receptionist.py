import pytest
from fastapi.testclient import TestClient

from app.database import DatabaseManager, get_db
from app.main import create_app
from app.safety.emergency_rules import evaluate_emergency_rules
from app.voice.gemini_live import (
    _merge_transcript_chunk,
    advance_state_from_transcript,
    detect_language_and_intent,
)
from app.voice.tools import HospitalVoiceToolbox, VoiceSessionContext


@pytest.fixture()
def env():
    test_db = DatabaseManager(sqlite_path=":memory:")
    app = create_app()
    app.dependency_overrides[get_db] = lambda: test_db
    with TestClient(app) as client:
        yield test_db, client
    app.dependency_overrides.clear()


STAFF = {"x-demo-role": "supervisor", "x-demo-user-id": "staff-sup-1"}


def test_1_2_3_4_multilingual_conversations_and_code_switching(env):
    _, client = env

    # 1. English
    r_en = client.post(
        "/api/v1/voice/fallback-turn",
        headers=STAFF,
        json={"utterance": "I want to book an appointment in Cardiology today."},
    )
    assert r_en.status_code == 200
    assert r_en.json()["language"] == "English"
    assert r_en.json()["intent"] in ("appointment_booking", "doctor_availability")

    # 2. Hindi
    r_hi = client.post(
        "/api/v1/voice/fallback-turn",
        headers=STAFF,
        json={"utterance": "मुझे कार्डियोलॉजी डॉक्टर से अपॉइंटमेंट चाहिए।"},
    )
    assert r_hi.status_code == 200
    assert r_hi.json()["language"] == "Hindi"

    # 3. Kannada
    r_kn = client.post(
        "/api/v1/voice/fallback-turn",
        headers=STAFF,
        json={"utterance": "ನನಗೆ ಕಾರ್ಡಿಯಾಲಜಿ appointment ಬೇಕು."},
    )
    assert r_kn.status_code == 200
    assert r_kn.json()["language"] == "Kannada"

    # 4. Hindi-English code switching
    r_mix = client.post(
        "/api/v1/voice/fallback-turn",
        headers=STAFF,
        json={"utterance": "Mujhe Dr. Rostova ke saath appointment timing chahiye."},
    )
    assert r_mix.status_code == 200
    assert r_mix.json()["language"] == "Hindi"


def test_5_to_12_patient_booking_journey_rag_and_tools(env):
    db, client = env
    conv_res = client.post("/api/v1/conversations", headers=STAFF, json={"language": "English"}).json()
    conv_id = conv_res["id"]

    ctx = VoiceSessionContext(conversation_id=conv_id, actor_id="staff-sup-1")
    tb = HospitalVoiceToolbox(db, ctx)

    # 5. New patient registration
    reg = tb.execute_tool(
        "register_patient",
        {
            "full_name": "Ananya Rao",
            "date_of_birth": "1992-08-14",
            "gender": "Female",
            "phone": "+91 98450 11223",
            "preferred_language": "Kannada",
            "primary_department": "Cardiology",
        },
    )
    assert reg["status"] == "registered"
    pid = reg["patient_id"]
    jrn_id = reg["journey_id"]

    # 10. Doctor availability lookup
    avail = tb.execute_tool(
        "check_doctor_availability",
        {"doctor_name_or_id": "Dr. Elena Rostova", "appointment_date": "2026-12-30"},
    )
    assert len(avail["available_slots"]) > 0
    slot = avail["available_slots"][0]

    # 7. Booking without explicit confirmation must be blocked
    unconfirmed = tb.execute_tool(
        "book_appointment",
        {
            "patient_id": pid,
            "doctor_id_or_name": "Dr. Elena Rostova",
            "appointment_date": "2026-12-30",
            "appointment_time": slot,
            "confirmed_by_patient": False,
        },
    )
    assert unconfirmed["status"] == "confirmation_required"

    # Confirmed booking succeeds
    booked = tb.execute_tool(
        "book_appointment",
        {
            "patient_id": pid,
            "doctor_id_or_name": "Dr. Elena Rostova",
            "appointment_date": "2026-12-30",
            "appointment_time": slot,
            "confirmed_by_patient": True,
        },
    )
    assert booked["status"] == "booked"
    apt_id = booked["appointment_id"]

    # Send notification
    notif = tb.execute_tool(
        "send_appointment_confirmation",
        {"patient_id": pid, "appointment_summary": f"Confirmed with Dr. Rostova at {slot}"},
    )
    assert notif["status"] == "sent"

    # 8. Reschedule appointment
    next_slot = avail["available_slots"][1]
    resched = tb.execute_tool(
        "reschedule_appointment",
        {"patient_id": pid, "appointment_id": apt_id, "new_date": "2026-12-30", "new_time": next_slot},
    )
    assert resched["status"] == "rescheduled"

    # 9. Cancel appointment
    cancelled = tb.execute_tool(
        "cancel_appointment",
        {"patient_id": pid, "appointment_id": apt_id, "reason": "Patient requested"},
    )
    assert cancelled["status"] == "cancelled"

    # 11. Hospital FAQ / RAG retrieval
    hours = tb.execute_tool("get_hospital_hours", {})
    assert hours["found"] is True
    directions = tb.execute_tool("get_hospital_directions", {"department_name": "Cardiology"})
    assert directions["found"] is True

    # 12. Patient journey update
    jrn_up = tb.execute_tool(
        "update_patient_journey",
        {"patient_id": pid, "journey_id": jrn_id, "target_stage": "pre_visit", "notes": "Prep sent"},
    )
    assert jrn_up["journey"]["current_stage"] == "pre_visit"


def test_6_returning_patient_verification_and_phi_guard(env):
    db, client = env
    conv = client.post("/api/v1/conversations", headers=STAFF, json={"language": "English"}).json()
    ctx = VoiceSessionContext(conversation_id=conv["id"], actor_id="staff-sup-1")
    tb = HospitalVoiceToolbox(db, ctx)

    # Search returning patient pat-101 (Clara Morales) including phonetic ASR variant ("Clara Morellis")
    search_phon = tb.execute_tool("search_patient", {"query": "Clara Morellis"})
    assert search_phon["count"] >= 1
    assert search_phon["candidates"][0]["full_name"] == "Clara Morales"
    search = tb.execute_tool("search_patient", {"query": "Clara Morales"})
    assert search["count"] >= 1
    pid = search["candidates"][0]["patient_id"]

    # PHI blocked before DOB verification
    blocked = tb.execute_tool("get_patient_details", {"patient_id": pid})
    assert "error" in blocked and blocked["verified"] is False

    # Wrong DOB rejected
    wrong = tb.execute_tool("verify_patient", {"patient_id": pid, "date_of_birth": "1900-01-01"})
    assert wrong["verified"] is False

    # Correct DOB succeeds and unlocks details
    ok = tb.execute_tool("verify_patient", {"patient_id": pid, "date_of_birth": "1978-04-14"})
    assert ok["verified"] is True
    details = tb.execute_tool("get_patient_details", {"patient_id": pid})
    assert details["full_name"] == "Clara Morales"


def test_13_14_conversation_memory_and_recovery(env):
    _, client = env
    turn1 = client.post(
        "/api/v1/voice/fallback-turn",
        headers=STAFF,
        json={"utterance": "What are hospital emergency hours?"},
    )
    assert turn1.status_code == 200
    cid = turn1.json()["conversation_id"]

    rec = client.post(f"/api/v1/voice/conversations/{cid}/recover", headers=STAFF)
    assert rec.status_code == 200
    assert len(rec.json()["conversation"]["messages"]) >= 2


def test_15_16_human_handoff_and_multilingual_112_safety(env):
    db, client = env
    # 16. Deterministic emergency safety rules in EN, HI, KN referencing 112
    for text, lang in [
        ("I have severe chest pain and difficulty breathing", "English"),
        ("मुझे सीने में दर्द और सांस लेने में तकलीफ हो रही है", "Hindi"),
        ("ನನಗೆ ಎದೆ ನೋವು ಮತ್ತು ಉಸಿರಾಟದ ತೊಂದರೆ ಇದೆ", "Kannada"),
    ]:
        ev = evaluate_emergency_rules(text, lang)
        assert ev.is_emergency is True
        assert ev.urgency_level == "Critical"
        assert "112" in ev.safe_directive

    # Fallback endpoint immediately triggers escalation on emergency utterance
    emg = client.post(
        "/api/v1/voice/fallback-turn",
        headers=STAFF,
        json={"utterance": "Seene mein dard hai aur saans nahi aa rahi"},
    )
    assert emg.status_code == 200
    assert emg.json()["is_emergency"] is True
    assert "112" in emg.json()["reply"]

    # 15. Explicit human handoff tool
    conv = client.post("/api/v1/conversations", headers=STAFF, json={"language": "English"}).json()
    tb = HospitalVoiceToolbox(db, VoiceSessionContext(conversation_id=conv["id"]))
    handoff = tb.execute_tool("create_human_handoff", {"reason": "Caller requested supervisor"})
    assert handoff["status"] == "handoff_created"


def test_17_20_gemini_key_missing_and_tool_failure_handling(env):
    db, client = env
    # 17. Voice status & WebSocket missing key error handling
    status_res = client.get("/api/v1/voice/status", headers=STAFF)
    assert status_res.status_code == 200
    assert "gemini_live_model" in status_res.json()

    if not status_res.json()["gemini_configured"]:
        with client.websocket_connect("/api/v1/voice/live?language=English") as ws:
            err_msg = ws.receive_json()
            assert err_msg["type"] == "error"
            assert err_msg["code"] == "GEMINI_KEY_MISSING"

    # 20. Tool execution failure handling (unknown tool + missing fields)
    conv = client.post("/api/v1/conversations", headers=STAFF, json={"language": "English"}).json()
    ctx = VoiceSessionContext(conversation_id=conv["id"])
    tb = HospitalVoiceToolbox(db, ctx)
    bad = tb.execute_tool("nonexistent_tool", {})
    assert "error" in bad
    assert ctx.tool_failures >= 1


def test_21_conversation_state_machine_and_transcript_delta_merging(env):
    db, client = env
    conv = client.post("/api/v1/conversations", headers=STAFF, json={"language": "English"}).json()
    ctx = VoiceSessionContext(conversation_id=conv["id"], actor_id="staff-sup-1")
    tb = HospitalVoiceToolbox(db, ctx)

    # Chunk merging preserves subwords ("He"+"llo") and word spaces (" new patient") cleanly
    merged = _merge_transcript_chunk("", "Are you a")
    merged = _merge_transcript_chunk(merged, " new pati")
    merged = _merge_transcript_chunk(merged, "ent or returning?")
    assert merged == "Are you a new patient or returning?"

    # Greeting -> New Patient -> Registration -> Slot Selection -> Booking Confirmation -> Completed
    assert ctx.conversation_state == "greeting"
    advance_state_from_transcript(ctx, "I am a new patient", "English", "new_patient_registration")
    assert ctx.conversation_state == "new_patient_registration"
    assert ctx.patient_type == "new"

    reg = tb.execute_tool(
        "register_patient",
        {
            "full_name": "Rohan Kulkarni",
            "date_of_birth": "1991-03-22",
            "gender": "Male",
            "phone": "+91 98800 44556",
            "extra_unexpected_kwarg": "ignored-safely",
        },
    )
    assert reg["status"] == "registered"
    assert ctx.conversation_state == "department_selection"

    slots = tb.execute_tool(
        "get_available_slots",
        {"department_name": "Cardiology", "appointment_date": "2026-12-31"},
    )
    assert len(slots["doctors"]) >= 1
    assert ctx.conversation_state == "slot_selection"
    doc_name = slots["doctors"][0]["doctor_name"]
    chosen_slot = slots["doctors"][0]["available_slots"][0]

    # Voice ASR slight mispronunciation / phonetic variation asks verbal confirmation first
    suggested = tb.execute_tool(
        "suggest_doctor_matches",
        {"spoken_name": "Dr. Elina Rostava", "department_name": "Cardiology"},
    )
    assert suggested["found"] is True
    assert suggested["needs_verbal_confirmation"] is True
    assert suggested["suggested_matches"][0]["doctor_name"] == "Dr. Elena Rostova"

    need_confirm = tb.execute_tool(
        "check_doctor_availability",
        {"doctor_name_or_id": "Dr. Elena Rastova", "appointment_date": "2026-12-31"},
    )
    assert need_confirm["status"] == "doctor_confirmation_required"
    assert need_confirm["suggested_matches"][0]["doctor_name"] == "Dr. Elena Rostova"

    confirmed_doc = tb.execute_tool(
        "check_doctor_availability",
        {
            "doctor_name_or_id": "Dr. Elena Rastova",
            "appointment_date": "2026-12-31",
            "doctor_confirmed": True,
        },
    )
    assert "error" not in confirmed_doc
    assert confirmed_doc["doctor_name"] == "Dr. Elena Rostova"

    # Patient verbally corrects phone/email mid-call
    corrected = tb.execute_tool(
        "update_patient_contact",
        {"patient_id": reg["patient_id"], "phone": "+91 98800 99887", "email": "rohan.k@example.com"},
    )
    assert corrected["status"] == "updated"
    assert corrected["phone"] == "+91 98800 99887"

    pending = tb.execute_tool(
        "book_appointment",
        {
            "patient_id": reg["patient_id"],
            "doctor_id_or_name": doc_name,
            "appointment_date": "2026-12-31",
            "appointment_time": chosen_slot,
            "confirmed_by_patient": False,
        },
    )
    assert pending["status"] == "confirmation_required"
    assert ctx.conversation_state == "booking_confirmation"

    booked = tb.execute_tool(
        "book_appointment",
        {
            "patient_id": reg["patient_id"],
            "doctor_id_or_name": doc_name,
            "appointment_date": "2026-12-31",
            "appointment_time": chosen_slot,
            "confirmed_by_patient": True,
            "doctor_confirmed": True,
            "reason_for_visit": "Chest checkup follow-up",
        },
    )
    assert booked["status"] == "booked"
    assert ctx.conversation_state == "booking_completed"
    assert ctx.collected_info["booking_id"] == booked["appointment_id"]

    # Duplicate booking retry in same call returns existing booking without double-booking error
    dup = tb.execute_tool(
        "book_appointment",
        {
            "patient_id": reg["patient_id"],
            "doctor_id_or_name": doc_name,
            "appointment_date": "2026-12-31",
            "appointment_time": chosen_slot,
            "confirmed_by_patient": True,
            "doctor_confirmed": True,
        },
    )
    assert dup["status"] == "booked"
    assert dup["duplicate_prevented"] is True
    assert dup["booking_id"] == booked["appointment_id"]
