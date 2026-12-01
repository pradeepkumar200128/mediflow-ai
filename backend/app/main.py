import logging
from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import get_settings
from app.database import DatabaseManager, get_db
from app.security import RequestSizeLimitMiddleware, SecurityHeadersMiddleware
from app.api import (
    analytics,
    appointments,
    audit,
    auth_routes,
    conversations,
    dashboard,
    departments,
    documents,
    escalations,
    journeys,
    knowledge,
    orchestration,
    patients,
    voice,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("mediflow.api")


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="MediFlow AI — Enterprise Hospital Reception & Patient Journey API",
        version="2.0.0",
        description=(
            "Modular FastAPI backend for MediFlow AI with Supabase PostgreSQL integration, "
            "transaction-safe scheduling, 12-stage Patient Journey orchestration, persistent "
            "conversation memory, enterprise analytics, and role-enforced clinical security."
        ),
    )

    app.add_middleware(RequestSizeLimitMiddleware)
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "x-demo-role",
            "x-demo-user-id",
            "x-demo-patient-id",
            "x-demo-doctor-id",
        ],
    )

    @app.exception_handler(Exception)
    async def safe_unhandled_exception_handler(request: Request, exc: Exception):
        logger.error("Unhandled error on %s %s: %s", request.method, request.url.path, type(exc).__name__)
        return JSONResponse(
            status_code=500,
            content={"detail": "An internal processing error occurred. Reference logged safely."},
        )

    prefix = settings.mediflow_api_prefix
    app.include_router(auth_routes.router, prefix=prefix)
    app.include_router(dashboard.router, prefix=prefix)
    app.include_router(patients.router, prefix=prefix)
    app.include_router(appointments.router, prefix=prefix)
    app.include_router(departments.router, prefix=prefix)
    app.include_router(journeys.router, prefix=prefix)
    app.include_router(conversations.router, prefix=prefix)
    app.include_router(escalations.router, prefix=prefix)
    app.include_router(knowledge.router, prefix=prefix)
    app.include_router(documents.router, prefix=prefix)
    app.include_router(audit.router, prefix=prefix)
    app.include_router(orchestration.router, prefix=prefix)
    app.include_router(analytics.router, prefix=prefix)
    app.include_router(voice.router, prefix=prefix)

    @app.get("/health", tags=["System"])
    def health_check(db: DatabaseManager = Depends(get_db)):
        return {
            "status": "ok",
            "service": "mediflow-ai-backend",
            "environment": settings.mediflow_env,
            "database_mode": db.mode,
            "supabase_configured": settings.is_supabase_configured,
            "gemini_configured": settings.is_gemini_configured,
        }

    @app.get("/health/ready", tags=["System"])
    def readiness_check(db: DatabaseManager = Depends(get_db)):
        db_ok = True
        db_detail = "sqlite_ready"
        if db.mode == "supabase":
            try:
                db.supabase.table("departments").select("id").limit(1).execute()
                db_detail = "supabase_connected"
            except Exception as exc:
                db_ok = False
                db_detail = f"supabase_error:{type(exc).__name__}"
        return JSONResponse(
            status_code=200 if db_ok else 503,
            content={
                "status": "ready" if db_ok else "degraded",
                "database_mode": db.mode,
                "database_check": db_detail,
                "gemini_configured": settings.is_gemini_configured,
            },
        )

    logger.info("MediFlow AI FastAPI initialized (db_mode=%s)", get_db().mode)
    return app


app = create_app()
