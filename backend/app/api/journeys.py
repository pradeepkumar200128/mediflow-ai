from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel

from app.auth import AuthActor, get_current_actor, require_staff
from app.database import DatabaseManager, get_db
from app.schemas.models import JourneyStage, JourneyTransitionRequest
from app.services.audit_service import AuditService
from app.services.journey_service import JourneyService

router = APIRouter(prefix="/journeys", tags=["Patient Journeys"])


class JourneyCreateRequest(BaseModel):
    patient_id: str
    initial_stage: JourneyStage = "first_contact"
    appointment_id: Optional[str] = None


def _service(db: DatabaseManager = Depends(get_db)) -> JourneyService:
    return JourneyService(db, AuditService(db))


@router.post("", status_code=status.HTTP_201_CREATED)
def initialize_or_recover_journey(
    payload: JourneyCreateRequest,
    actor: AuthActor = Depends(require_staff),
    svc: JourneyService = Depends(_service),
):
    return svc.ensure_active_journey(
        patient_id=payload.patient_id,
        initial_stage=payload.initial_stage,
        appointment_id=payload.appointment_id,
        actor_name=actor.full_name,
    )


@router.get("")
def list_journeys(
    patient_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(get_current_actor),
    svc: JourneyService = Depends(_service),
):
    if not actor.is_staff:
        if not actor.patient_id or (patient_id and patient_id != actor.patient_id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Patients may only access their own journey records.",
            )
        patient_id = actor.patient_id
    return svc.list_journeys(patient_id=patient_id)


@router.get("/{journey_id}")
def get_journey(
    journey_id: str,
    actor: AuthActor = Depends(get_current_actor),
    svc: JourneyService = Depends(_service),
):
    journey = svc.get_journey(journey_id)
    if not actor.is_staff and journey.get("patient_id") != actor.patient_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access restricted.")
    return journey


@router.post("/{journey_id}/transition")
def transition_journey_stage(
    journey_id: str,
    payload: JourneyTransitionRequest,
    actor: AuthActor = Depends(require_staff),
    svc: JourneyService = Depends(_service),
):
    return svc.transition_stage(
        journey_id=journey_id,
        target_stage=payload.target_stage,
        actor_id=actor.user_id,
        actor_name=actor.full_name,
        notes=payload.notes,
        allow_reschedule=payload.allow_reschedule,
    )
