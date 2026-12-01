from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request, WebSocket
from pydantic import BaseModel, Field

from app.auth import AuthActor, authenticate_websocket, get_optional_actor, require_roles
from app.config import get_settings
from app.database import DatabaseManager, get_db
from app.security import rate_limiter
from app.services.audit_service import AuditService
from app.services.conversation_service import ConversationService
from app.services.journey_service import JourneyService
from app.voice.gemini_live import GeminiLiveRelay, TextFallbackReceptionist

router = APIRouter(prefix="/voice", tags=["Live Voice AI"])


class FallbackTurnRequest(BaseModel):
    utterance: str = Field(..., min_length=1, max_length=2000)
    conversation_id: Optional[str] = None
    language: str = "Auto-Detect"
    verified_patient_id: Optional[str] = None


@router.get("/status")
def get_voice_status(
    request: Request,
    db: DatabaseManager = Depends(get_db),
):
    client_ip = request.client.host if request.client else "unknown"
    allowed, _, retry = rate_limiter.check(f"voice_st:{client_ip}", max_requests=60, window_seconds=60)
    if not allowed:
        raise HTTPException(status_code=429, detail=f"Rate limit exceeded. Retry in {retry}s.")
    settings = get_settings()
    return {
        "gemini_configured": settings.is_gemini_configured,
        "gemini_live_model": settings.gemini_live_model,
        "supported_languages": ["English", "Hindi", "Kannada"],
        "fallback_available": True,
        "database_mode": db.mode,
        "websocket_auth_enforced": True,
        "public_patient_voice_enabled": True,
    }


@router.post("/fallback-turn")
def process_fallback_turn(
    payload: FallbackTurnRequest,
    request: Request,
    actor: Optional[AuthActor] = Depends(get_optional_actor),
    db: DatabaseManager = Depends(get_db),
):
    client_ip = request.client.host if request.client else "unknown"
    rate_key = f"voice_fb:{actor.user_id}:{client_ip}" if actor else f"voice_fb_pub:{client_ip}"
    limit = 40 if (actor and actor.is_staff) else 25
    allowed, _, retry = rate_limiter.check(rate_key, max_requests=limit, window_seconds=60)
    if not allowed:
        raise HTTPException(status_code=429, detail=f"Voice text rate limit exceeded. Retry in {retry}s.")

    # Never trust client-supplied verified_patient_id for public or patient callers unless verified in conversation DB or matching actor.patient_id
    safe_verified_pid: Optional[str] = payload.verified_patient_id
    if actor is None or not actor.is_staff:
        safe_verified_pid = None
        if payload.verified_patient_id:
            if actor and actor.patient_id == payload.verified_patient_id:
                safe_verified_pid = actor.patient_id
            elif payload.conversation_id:
                try:
                    audit = AuditService(db)
                    conv_svc = ConversationService(db, audit, JourneyService(db, audit))
                    conv = conv_svc.get_conversation_with_messages(payload.conversation_id)
                    if conv.get("patient_id") == payload.verified_patient_id:
                        safe_verified_pid = payload.verified_patient_id
                except Exception:
                    safe_verified_pid = None

    return TextFallbackReceptionist(db).process_turn(
        utterance=payload.utterance,
        conversation_id=payload.conversation_id,
        selected_language=payload.language,
        verified_patient_id=safe_verified_pid,
        actor_id=actor.user_id if actor else "public-patient-caller",
        actor_name=actor.full_name if actor else "Patient Caller",
    )


@router.post("/conversations/{conversation_id}/recover")
def recover_conversation_context(
    conversation_id: str,
    actor: AuthActor = Depends(require_roles({"admin", "receptionist", "doctor", "nurse", "supervisor", "patient"})),
    db: DatabaseManager = Depends(get_db),
):
    audit = AuditService(db)
    journey_svc = JourneyService(db, audit)
    conv_svc = ConversationService(db, audit, journey_svc)
    conv = conv_svc.get_conversation_with_messages(conversation_id)
    if not actor.is_staff:
        if not actor.patient_id or conv.get("patient_id") != actor.patient_id:
            raise HTTPException(status_code=403, detail="Unauthorized conversation recovery blocked.")
    journeys = (
        journey_svc.list_journeys(patient_id=conv["patient_id"])
        if conv.get("patient_id")
        else []
    )
    return {
        "conversation": conv,
        "active_journey": journeys[0] if journeys else None,
    }


@router.websocket("/live")
async def gemini_live_websocket(
    websocket: WebSocket,
    language: str = Query(default="Auto-Detect"),
    conversation_id: Optional[str] = Query(default=None),
    db: DatabaseManager = Depends(get_db),
):
    client_ip = websocket.client.host if websocket.client else "unknown"
    allowed, _, _retry = rate_limiter.check(f"voice_ws:{client_ip}", max_requests=20, window_seconds=60)
    if not allowed:
        await websocket.close(code=1008, reason="Too many live voice connection attempts. Retry shortly.")
        return

    try:
        ws_actor = await authenticate_websocket(websocket, db, allow_public_patient=True)
    except PermissionError:
        return
    relay = GeminiLiveRelay(db)
    await relay.handle_websocket(
        websocket,
        preferred_language=language,
        conversation_id=conversation_id,
        ws_actor=ws_actor,
    )
