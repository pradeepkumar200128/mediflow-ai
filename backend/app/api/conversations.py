from fastapi import APIRouter, Depends, HTTPException, status

from app.auth import AuthActor, get_current_actor, require_staff
from app.database import DatabaseManager, get_db
from app.schemas.models import (
    ConversationCreate,
    ConversationEndRequest,
    ConversationMessageCreate,
    ConversationVerifyLink,
)
from app.services.audit_service import AuditService
from app.services.conversation_service import ConversationService
from app.services.journey_service import JourneyService

router = APIRouter(prefix="/conversations", tags=["Conversations"])


def _service(db: DatabaseManager = Depends(get_db)) -> ConversationService:
    audit = AuditService(db)
    return ConversationService(db, audit, JourneyService(db, audit))


@router.post("", status_code=status.HTTP_201_CREATED)
def create_conversation(
    payload: ConversationCreate,
    actor: AuthActor = Depends(require_staff),
    svc: ConversationService = Depends(_service),
):
    return svc.create_conversation(payload, actor.user_id, actor.full_name)


@router.get("/patient/{patient_id}")
def list_patient_conversations(
    patient_id: str,
    actor: AuthActor = Depends(get_current_actor),
    svc: ConversationService = Depends(_service),
):
    if not actor.is_staff and actor.patient_id != patient_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Patients may not inspect another patient's conversations.",
        )
    return svc.list_patient_conversations(patient_id)


@router.get("/{conversation_id}")
def get_conversation(
    conversation_id: str,
    actor: AuthActor = Depends(get_current_actor),
    svc: ConversationService = Depends(_service),
):
    conv = svc.get_conversation_with_messages(conversation_id)
    if not actor.is_staff:
        if not conv.get("identity_verified") or conv.get("patient_id") != actor.patient_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Conversation access restricted.",
            )
    return conv


@router.post("/{conversation_id}/messages", status_code=status.HTTP_201_CREATED)
def add_message(
    conversation_id: str,
    payload: ConversationMessageCreate,
    actor: AuthActor = Depends(require_staff),
    svc: ConversationService = Depends(_service),
):
    return svc.add_message(conversation_id, payload)


@router.post("/{conversation_id}/verify-link")
def verify_and_link_patient(
    conversation_id: str,
    payload: ConversationVerifyLink,
    actor: AuthActor = Depends(require_staff),
    svc: ConversationService = Depends(_service),
):
    return svc.link_verified_patient(conversation_id, payload.patient_id, actor.user_id, actor.full_name)


@router.post("/{conversation_id}/end")
def end_conversation(
    conversation_id: str,
    payload: ConversationEndRequest,
    actor: AuthActor = Depends(require_staff),
    svc: ConversationService = Depends(_service),
):
    return svc.end_conversation(conversation_id, payload, actor.user_id, actor.full_name)
