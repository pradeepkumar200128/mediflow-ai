from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.auth import AuthActor, require_roles, require_staff
from app.database import DatabaseManager, get_db
from app.schemas.models import (
    EscalationAcknowledge,
    EscalationCreate,
    EscalationResolve,
    SafetyEvaluateRequest,
)
from app.security import rate_limiter
from app.services.audit_service import AuditService
from app.services.escalation_service import EscalationService

router = APIRouter(prefix="/escalations", tags=["Emergency Escalations"])


def _service(db: DatabaseManager = Depends(get_db)) -> EscalationService:
    return EscalationService(db, AuditService(db))


@router.get("")
def list_escalations(
    status_filter: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(require_staff),
    svc: EscalationService = Depends(_service),
):
    return svc.list_escalations(status_filter=status_filter)


@router.post("", status_code=status.HTTP_201_CREATED)
def create_escalation(
    payload: EscalationCreate,
    actor: AuthActor = Depends(require_staff),
    svc: EscalationService = Depends(_service),
):
    return svc.create_escalation(payload, actor.user_id, actor.full_name)


@router.post("/evaluate")
def evaluate_safety(
    payload: SafetyEvaluateRequest,
    actor: AuthActor = Depends(require_staff),
    svc: EscalationService = Depends(_service),
):
    allowed, _remaining, retry_after = rate_limiter.check(
        f"safety-eval:{actor.user_id}", max_requests=30, window_seconds=60
    )
    if not allowed:
        AuditService(svc.db).record(
            actor_id=actor.user_id,
            actor_name=actor.full_name,
            actor_type="Staff",
            category="System",
            action="Safety evaluation rate limit exceeded",
            resource_type="safety_engine",
            resource_id="evaluate",
            details={"event_type": "rate_limit_triggered", "actor_role": actor.role},
            status="Warning",
        )
        raise HTTPException(
            status_code=429,
            detail=f"Rate limit exceeded for safety evaluation. Retry in {retry_after}s.",
        )
    return svc.evaluate_and_maybe_escalate(
        utterance=payload.utterance,
        patient_id=payload.patient_id,
        conversation_id=payload.conversation_id,
    )


@router.post("/{escalation_id}/acknowledge")
def acknowledge_escalation(
    escalation_id: str,
    payload: EscalationAcknowledge,
    actor: AuthActor = Depends(require_roles({"admin", "nurse", "doctor", "supervisor", "receptionist"})),
    svc: EscalationService = Depends(_service),
):
    return svc.acknowledge(escalation_id, payload, actor.user_id, actor.full_name)


@router.post("/{escalation_id}/resolve")
def resolve_escalation(
    escalation_id: str,
    payload: EscalationResolve,
    actor: AuthActor = Depends(require_roles({"admin", "nurse", "doctor", "supervisor"})),
    svc: EscalationService = Depends(_service),
):
    return svc.resolve(escalation_id, payload, actor.user_id, actor.full_name)
