from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request, WebSocket
from pydantic import BaseModel, Field

from app.auth import AuthActor, authenticate_websocket, require_staff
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
    actor: AuthActor = Depends(require_staff),
    db: DatabaseManager = Depends(get_db),
):
    settings = get_settings()
    return {
        "gemini_configured": settings.is_gemini_configured,
        "gemini_live_model": settings.gemini_live_model,
        "supported_languages": ["English", "Hindi", "Kannada"],
        "fallback_available": True,
        "database_mode": db.mode,
        "websocket_auth_enforced": True,
    }


@router.post("/fallback-turn")
def process_fallback_turn(
    payload: FallbackTurnRequest,
    request: Request,
    actor: AuthActor = Depends(require_staff),
    db: DatabaseManager = Depends(get_db),
):
    client_ip = request.client.host if request.client else "unknown"
    allowed, _, retry = rate_limiter.check(f"voice_fb:{actor.user_id}:{client_ip}", max_requests=40, window_seconds=60)
    if not allowed:
        raise HTTPException(status_code=429, detail=f"Voice text rate limit exceeded. Retry in {retry}s.")

    return TextFallbackReceptionist(db).process_turn(
        utterance=payload.utterance,
        conversation_id=payload.conversation_id,
        selected_language=payload.language,
        verified_patient_id=payload.verified_patient_id,
        actor_id=actor.user_id,
        actor_name=actor.full_name,
    )


@router.post("/conversations/{conversation_id}/recover")
def recover_conversation_context(
    conversation_id: str,
    actor: AuthActor = Depends(require_staff),
    db: DatabaseManager = Depends(get_db),
):
    audit = AuditService(db)
    journey_svc = JourneyService(db, audit)
    conv_svc = ConversationService(db, audit, journey_svc)
    conv = conv_svc.get_conversation_with_messages(conversation_id)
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
    try:
        ws_actor = await authenticate_websocket(websocket, db)
    except PermissionError:
        return
    relay = GeminiLiveRelay(db)
    await relay.handle_websocket(
        websocket,
        preferred_language=language,
        conversation_id=conversation_id,
        ws_actor=ws_actor,
    )
