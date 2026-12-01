"""Comprehensive 20-case security, privacy, RBAC, WebSocket, file, and audit test suite (Prompt 9)."""

import json
import sqlite3
import time
from pathlib import Path

import jwt
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.config import get_settings
from app.database import DatabaseManager, get_db
from app.main import create_app
from app.security import rate_limiter, sanitize_log_details
from app.services.audit_service import AuditService
from app.voice.tools import HospitalVoiceToolbox, VoiceSessionContext

ADMIN = {"x-demo-role": "admin", "x-demo-user-id": "staff-adm-1"}
SUPERVISOR = {"x-demo-role": "supervisor", "x-demo-user-id": "staff-sup-1"}
RECEPTIONIST = {"x-demo-role": "receptionist", "x-demo-user-id": "staff-rec-1"}
NURSE = {"x-demo-role": "nurse", "x-demo-user-id": "staff-nur-1"}
DOCTOR_1 = {"x-demo-role": "doctor", "x-demo-user-id": "staff-doc-1", "x-demo-doctor-id": "doc-1"}
DOCTOR_2 = {"x-demo-role": "doctor", "x-demo-user-id": "staff-doc-2", "x-demo-doctor-id": "doc-2"}
PATIENT_101 = {"x-demo-role": "patient", "x-demo-user-id": "user-pat-101", "x-demo-patient-id": "pat-101"}
PATIENT_103 = {"x-demo-role": "patient", "x-demo-user-id": "user-pat-103", "x-demo-patient-id": "pat-103"}


@pytest.fixture()
def env():
    rate_limiter.reset()
    test_db = DatabaseManager(sqlite_path=":memory:")
    app = create_app()
    app.dependency_overrides[get_db] = lambda: test_db
    with TestClient(app, raise_server_exceptions=False) as client:
        yield test_db, client, app
    app.dependency_overrides.clear()
    rate_limiter.reset()


def test_01_unauthenticated_access_blocked_in_production(env, monkeypatch):
    _, client, _ = env
    settings = get_settings()
    monkeypatch.setattr(settings, "mediflow_env", "production")

    # Even with demo headers, production mode requires Bearer JWT
    r1 = client.get("/api/v1/patients", headers=ADMIN)
    assert r1.status_code == 401

    r2 = client.get("/api/v1/analytics/overview")
    assert r2.status_code == 401


def test_02_receptionist_blocked_from_admin_financial_and_clinical_reports(env):
    _, client, _ = env

    assert client.get("/api/v1/analytics/financial", headers=RECEPTIONIST).status_code == 403
    assert client.get("/api/v1/audit", headers=RECEPTIONIST).status_code == 403
    assert client.get("/api/v1/security/summary", headers=RECEPTIONIST).status_code == 403
    assert (
        client.post(
            "/api/v1/auth/users/staff-rec-1/role",
            headers=RECEPTIONIST,
            json={"role": "admin"},
        ).status_code
        == 403
    )
    assert client.get("/api/v1/orchestration/reports", headers=RECEPTIONIST).status_code == 403


def test_03_doctor_cannot_access_unrelated_patient_records(env):
    _, client, _ = env

    # doc-2 (Neurology) has apt-1003 (pat-104), NOT pat-101 (doc-1 Cardiology)
    res_other = client.get("/api/v1/patients/pat-101", headers=DOCTOR_2)
    assert res_other.status_code == 403

    res_patch = client.patch(
        "/api/v1/patients/pat-101",
        headers=DOCTOR_2,
        json={"department_preference": "Neurology"},
    )
    assert res_patch.status_code == 403

    # doc-1 DOES care for pat-101 -> permitted
    res_own = client.get("/api/v1/patients/pat-101", headers=DOCTOR_1)
    assert res_own.status_code == 200


def test_04_nurse_blocked_from_unauthorized_billing_and_financials(env):
    _, client, _ = env

    assert client.get("/api/v1/orchestration/billing", headers=NURSE).status_code == 403
    assert (
        client.patch(
            "/api/v1/orchestration/billing/bill-101",
            headers=NURSE,
            json={"payment_status": "Paid", "amount_paid": 240.0},
        ).status_code
        == 403
    )
    assert client.get("/api/v1/analytics/financial", headers=NURSE).status_code == 403


def test_05_ordinary_user_cannot_elevate_own_role(env):
    _, client, _ = env

    r_sync = client.post(
        "/api/v1/auth/sync-profile",
        headers=RECEPTIONIST,
        json={"full_name": "Self Elevator", "role": "admin"},
    )
    assert r_sync.status_code == 403
    assert "elevate" in r_sync.json()["detail"].lower() or "admin" in r_sync.json()["detail"].lower()


def test_06_patient_cannot_access_another_patients_records(env):
    _, client, _ = env

    assert client.get("/api/v1/patients/pat-103", headers=PATIENT_101).status_code == 403
    assert client.get("/api/v1/orchestration/billing?patient_id=pat-103", headers=PATIENT_101).status_code == 403
    assert client.get("/api/v1/orchestration/reports?patient_id=pat-103", headers=PATIENT_101).status_code == 403
    assert client.get("/api/v1/journeys?patient_id=pat-103", headers=PATIENT_101).status_code == 403

    # Own patient data works cleanly
    assert client.get("/api/v1/patients/pat-101", headers=PATIENT_101).status_code == 200
    assert client.get("/api/v1/orchestration/billing?patient_id=pat-101", headers=PATIENT_101).status_code == 200


def test_07_unauthorized_appointment_reschedule_by_other_doctor(env):
    _, client, _ = env

    # apt-1001 belongs to doc-1 / pat-101; doc-2 cannot reschedule it
    r = client.patch(
        "/api/v1/appointments/apt-1001/reschedule",
        headers=DOCTOR_2,
        json={"appointment_date": "2026-12-20", "appointment_time": "11:00 AM"},
    )
    assert r.status_code == 403


def test_08_unauthorized_report_download_blocked(env):
    _, client, _ = env

    # Upload real PDF first as admin on rep-102 (belongs to pat-103 / doc-3)
    up = client.post(
        "/api/v1/documents/reports/rep-102/upload",
        headers=ADMIN,
        files={"file": ("knee_mri.pdf", b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n", "application/pdf")},
    )
    assert up.status_code == 200

    # pat-101 cannot download pat-103's rep-102
    assert client.get("/api/v1/documents/reports/rep-102/download", headers=PATIENT_101).status_code == 403
    # Receptionist cannot download confidential clinical PDF
    assert client.get("/api/v1/documents/reports/rep-102/download", headers=RECEPTIONIST).status_code == 403
    # doc-2 cannot download doc-3's report
    assert client.get("/api/v1/documents/reports/rep-102/download", headers=DOCTOR_2).status_code == 403
    # Owner pat-103 CAN download rep-102!
    dl = client.get("/api/v1/documents/reports/rep-102/download", headers=PATIENT_103)
    assert dl.status_code == 200
    assert dl.content.startswith(b"%PDF-1.4")
    assert dl.headers.get("X-Content-Type-Options") == "nosniff"


def test_09_expired_jwt_rejected(env, monkeypatch):
    _, client, _ = env
    settings = get_settings()
    secret = "test-super-secret-jwt-key-32-chars-minimum"
    monkeypatch.setattr(settings, "supabase_jwt_secret", secret)

    expired_token = jwt.encode(
        {
            "sub": "00000000-0000-0000-0000-000000000101",
            "exp": int(time.time()) - 120,
            "role": "authenticated",
            "user_metadata": {"role": "admin"},
        },
        secret,
        algorithm="HS256",
    )
    res = client.get("/api/v1/patients", headers={"Authorization": f"Bearer {expired_token}"})
    assert res.status_code == 401
    assert "expired" in res.json()["detail"].lower()


def test_10_invalid_authentication_token_rejected(env):
    _, client, _ = env
    res = client.get("/api/v1/patients", headers={"Authorization": "Bearer totally.invalid.token"})
    assert res.status_code == 401


def test_11_input_validation_and_payload_size_limit(env):
    _, client, _ = env

    # Missing required fields -> 422 validation error
    bad_patient = client.post("/api/v1/patients", headers=RECEPTIONIST, json={"full_name": ""})
    assert bad_patient.status_code == 422

    # Content-Length exceeding 6 MB rejected by RequestSizeLimitMiddleware with 413
    oversized = client.post(
        "/api/v1/escalations/evaluate",
        headers={**ADMIN, "Content-Length": str(7 * 1024 * 1024)},
        json={"utterance": "hello"},
    )
    assert oversized.status_code == 413


def test_12_rate_limiting_triggered_on_sensitive_endpoints(env):
    _, client, _ = env

    # /auth/security-event allows max 30/min
    statuses = []
    for _ in range(32):
        r = client.post(
            "/api/v1/auth/security-event",
            json={"event_type": "auth_login_failed", "email_masked": "ab***@example.org", "outcome": "Warning"},
        )
        statuses.append(r.status_code)
    assert 429 in statuses


def test_13_websocket_authentication_blocks_url_tokens_and_unauthenticated(env, monkeypatch):
    _, client, _ = env

    # Token passed in URL query parameter must be rejected (1008)
    with pytest.raises(WebSocketDisconnect) as exc_url:
        with client.websocket_connect("/api/v1/voice/live?token=secret-url-jwt") as ws:
            ws.receive_json()
    assert exc_url.value.code == 1008

    # First-frame auth with invalid Bearer token must reject cleanly
    with pytest.raises(WebSocketDisconnect) as exc_bad:
        with client.websocket_connect("/api/v1/voice/live") as ws:
            ws.send_json({"type": "auth", "token": "bad.jwt.value"})
            ws.receive_json()
    assert exc_bad.value.code == 1008

    # Production mode without auth rejected on connect
    settings = get_settings()
    monkeypatch.setattr(settings, "mediflow_env", "production")
    with pytest.raises(WebSocketDisconnect) as exc_prod:
        with client.websocket_connect("/api/v1/voice/live") as ws:
            ws.receive_json()
    assert exc_prod.value.code == 1008


def test_14_unauthorized_gemini_tool_execution_blocked_before_verification(env):
    test_db, _, _ = env
    toolbox = HospitalVoiceToolbox(test_db, VoiceSessionContext(conversation_id="conv-sec-1"))

    # Cannot read patient PHI without identity verification
    res_phi = toolbox.execute_tool("get_patient_details", {"patient_id": "pat-101"})
    assert "error" in res_phi
    assert "verify" in res_phi["error"].lower()

    # Cannot read billing without identity verification
    res_bill = toolbox.execute_tool("get_billing_status", {"patient_id": "pat-101"})
    assert "error" in res_bill

    # Wrong DOB fails identity verification and keeps session unverified
    bad_ver = toolbox.execute_tool("verify_patient", {"patient_id": "pat-101", "date_of_birth": "1999-01-01"})
    assert bad_ver.get("verified") is False


def test_15_audit_secret_scrubbing_and_no_frontend_secret_leak(env):
    test_db, _, _ = env

    scrubbed = sanitize_log_details(
        {
            "password": "SuperSecretPassword123!",
            "access_token": "eyJhbGciOi...",
            "gemini_api_key": "AIzaSecret",
            "cvv": "999",
            "phone": "+1 (415) 890-3321",
            "email": "clara.morales@example.org",
            "safe_note": "Booking confirmed",
        }
    )
    assert scrubbed["password"] == "[REDACTED]"
    assert scrubbed["access_token"] == "[REDACTED]"
    assert scrubbed["gemini_api_key"] == "[REDACTED]"
    assert scrubbed["cvv"] == "[REDACTED]"
    assert scrubbed["phone"].startswith("***-***-")
    assert "***@" in scrubbed["email"]
    assert scrubbed["safe_note"] == "Booking confirmed"

    # Also verify no service_role or GEMINI_API_KEY inside frontend src/
    src_dir = Path(__file__).resolve().parents[3] / "src"
    if src_dir.exists():
        for p in src_dir.rglob("*.ts*"):
            txt = p.read_text(encoding="utf-8", errors="ignore")
            assert "SUPABASE_SERVICE_ROLE_KEY" not in txt
            assert "AIza" not in txt


def test_16_audit_logs_immutable_and_no_delete_api(env):
    test_db, client, _ = env
    AuditService(test_db).record(
        "staff-adm-1",
        "Admin",
        "Staff",
        "System",
        "Immutable test event",
        "system",
        "test",
        {"event_type": "admin_config_change"},
    )

    # SQLite triggers must block UPDATE and DELETE on audit_logs
    with pytest.raises(sqlite3.DatabaseError):
        with test_db.transaction() as tx:
            tx.execute("DELETE FROM audit_logs WHERE action = 'Immutable test event'")

    with pytest.raises(sqlite3.DatabaseError):
        with test_db.transaction() as tx:
            tx.execute("UPDATE audit_logs SET action = 'Tampered' WHERE action = 'Immutable test event'")

    # No HTTP DELETE/PATCH audit endpoints exist
    assert client.delete("/api/v1/audit/aud-501", headers=ADMIN).status_code in (404, 405)


def test_17_file_upload_validation_blocks_executables_and_invalid_magic_bytes(env):
    _, client, _ = env

    # Block .exe extension
    bad_ext = client.post(
        "/api/v1/documents/reports/rep-101/upload",
        headers=ADMIN,
        files={"file": ("malware.exe", b"MZ\x90\x00", "application/octet-stream")},
    )
    assert bad_ext.status_code == 400

    # Block spoofed PDF without %PDF- signature
    bad_pdf = client.post(
        "/api/v1/documents/reports/rep-101/upload",
        headers=ADMIN,
        files={"file": ("../../etc/passwd.pdf", b"not-a-pdf-payload", "application/pdf")},
    )
    assert bad_pdf.status_code == 400

    # Block >5 MB file upload
    too_big = client.post(
        "/api/v1/documents/reports/rep-101/upload",
        headers=ADMIN,
        files={"file": ("huge.pdf", b"%PDF-1.4" + (b"0" * (5 * 1024 * 1024 + 10)), "application/pdf")},
    )
    assert too_big.status_code in (400, 413)


def test_18_security_headers_and_cors_enforcement(env):
    _, client, _ = env

    res = client.get("/health")
    assert res.status_code == 200
    assert res.headers.get("X-Content-Type-Options") == "nosniff"
    assert res.headers.get("X-Frame-Options") == "DENY"
    assert "default-src 'self'" in (res.headers.get("Content-Security-Policy") or "")

    api_res = client.get("/api/v1/analytics/overview", headers=ADMIN)
    assert "no-store" in (api_res.headers.get("Cache-Control") or "")

    # Untrusted CORS origin is NOT reflected
    evil_preflight = client.options(
        "/api/v1/patients",
        headers={"Origin": "https://evil.untrusted.example", "Access-Control-Request-Method": "GET"},
    )
    assert evil_preflight.headers.get("access-control-allow-origin") != "https://evil.untrusted.example"


def test_19_safe_error_handling_hides_internal_tracebacks(env):
    _, client, app = env

    @app.get("/api/v1/_test_crash")
    def _crash():
        raise RuntimeError("postgresql://secret_internal_connection_string_leak")

    res = client.get("/api/v1/_test_crash")
    assert res.status_code == 500
    body = res.json()
    assert "secret_internal_connection_string_leak" not in json.dumps(body)
    assert "Traceback" not in json.dumps(body)
    assert "internal processing error" in body["detail"].lower()


def test_20_pii_masking_applied_for_non_privileged_views(env):
    _, client, _ = env

    res_nurse = client.get("/api/v1/patients", headers=NURSE)
    assert res_nurse.status_code == 200
    rows = res_nurse.json()
    assert len(rows) > 0
    first = rows[0]
    assert first["phi_masked"] is True
    assert first["phone"].startswith("***-***-")
    assert "***@" in first["email"]
    assert first["insurance_member_id"].startswith("***")

    # Receptionist / Admin coordinating intake still get masked_* alongside full operational contact
    res_rec = client.get("/api/v1/patients", headers=RECEPTIONIST)
    assert res_rec.status_code == 200
    assert res_rec.json()[0]["phi_masked"] is False
    assert res_rec.json()[0]["masked_phone"].startswith("***-***-")


def test_21_public_patient_voice_works_without_admin_login_while_phi_stays_protected(env, monkeypatch):
    _, client, _ = env
    settings = get_settings()
    monkeypatch.setattr(settings, "mediflow_env", "production")

    # Patient/public callers CAN query voice status and use Text Fallback without admin login
    st = client.get("/api/v1/voice/status")
    assert st.status_code == 200
    assert st.json()["public_patient_voice_enabled"] is True

    # Client spoofing verified_patient_id='pat-101' without verifying DOB must have verified_patient_id stripped
    fb = client.post(
        "/api/v1/voice/fallback-turn",
        json={"utterance": "Show my appointments", "verified_patient_id": "pat-101"},
    )
    assert fb.status_code == 200
    assert fb.json().get("verified_patient_id") is None

    # Public patient WebSocket handshake {"type":"auth","mode":"patient"} clears auth check cleanly
    if not st.json()["gemini_configured"]:
        with client.websocket_connect("/api/v1/voice/live?language=English") as ws:
            ws.send_json({"type": "auth", "mode": "patient"})
            msg = ws.receive_json()
            assert msg["code"] == "GEMINI_KEY_MISSING"

    # Admin/clinical endpoints STILL require authentication in production
    assert client.get("/api/v1/patients").status_code == 401
    assert client.get("/api/v1/analytics/overview").status_code == 401
