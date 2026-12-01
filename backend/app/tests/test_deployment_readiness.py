"""Production deployment readiness checks for CORS, health probes, and config normalization (Prompt 10)."""

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.database import DatabaseManager, get_db
from app.main import create_app


@pytest.fixture()
def prod_env(monkeypatch):
    test_db = DatabaseManager(sqlite_path=":memory:")
    settings = get_settings()
    monkeypatch.setattr(settings, "mediflow_env", "production")
    monkeypatch.setattr(settings, "allowed_origins", "https://mediflow-ai.vercel.app/, https://hospital.example.org")
    app = create_app()
    app.dependency_overrides[get_db] = lambda: test_db
    with TestClient(app) as client:
        yield client
    app.dependency_overrides.clear()


def test_01_cors_normalizes_allowed_origins_and_strips_localhost_in_production():
    s = Settings(
        mediflow_env="production",
        allowed_origins="https://mediflow-ai.vercel.app/",
        mediflow_cors_origins="http://localhost:5173,http://127.0.0.1:5173",
    )
    assert s.cors_origins_list == ["https://mediflow-ai.vercel.app"]


def test_02_health_and_readiness_endpoints(prod_env):
    r_health = prod_env.get("/health")
    assert r_health.status_code == 200
    body = r_health.json()
    assert body["status"] == "ok"
    assert body["environment"] == "production"
    assert "database_mode" in body
    assert "gemini_configured" in body

    r_ready = prod_env.get("/health/ready")
    assert r_ready.status_code == 200
    assert r_ready.json()["status"] == "ready"


def test_03_vercel_origin_cors_allowed_and_untrusted_denied(prod_env):
    ok_preflight = prod_env.options(
        "/api/v1/departments",
        headers={"Origin": "https://mediflow-ai.vercel.app", "Access-Control-Request-Method": "GET"},
    )
    assert ok_preflight.headers.get("access-control-allow-origin") == "https://mediflow-ai.vercel.app"

    bad_preflight = prod_env.options(
        "/api/v1/departments",
        headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET"},
    )
    assert bad_preflight.headers.get("access-control-allow-origin") != "http://localhost:5173"
