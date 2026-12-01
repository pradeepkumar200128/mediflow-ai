from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.auth import AuthActor, get_current_actor, require_roles
from app.database import DatabaseManager, get_db
from app.schemas.models import AppointmentCreate, AppointmentReschedule, AppointmentStatusUpdate
from app.services.appointment_service import AppointmentService
from app.services.audit_service import AuditService
from app.services.journey_service import JourneyService

router = APIRouter(prefix="/appointments", tags=["Appointments"])


def _service(db: DatabaseManager = Depends(get_db)) -> AppointmentService:
    audit = AuditService(db)
    return AppointmentService(db, audit, JourneyService(db, audit))


def _ensure_doctor_owns_appointment(svc: AppointmentService, appointment_id: str, actor: AuthActor) -> None:
    if actor.role == "doctor" and actor.doctor_id:
        apts = svc.list_appointments()
        match = next((a for a in apts if a["id"] == appointment_id), None)
        if not match:
            raise HTTPException(status_code=404, detail="Appointment not found.")
        if match.get("doctor_id") != actor.doctor_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Doctors may only modify appointments assigned to them.",
            )


@router.get("")
def list_appointments(
    appointment_date: Optional[str] = Query(default=None),
    department_id: Optional[str] = Query(default=None),
    doctor_id: Optional[str] = Query(default=None),
    patient_id: Optional[str] = Query(default=None),
    appointment_status: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(get_current_actor),
    svc: AppointmentService = Depends(_service),
):
    if not actor.is_staff:
        if not actor.patient_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access restricted.")
        patient_id = actor.patient_id
    elif actor.role == "doctor" and actor.doctor_id:
        doctor_id = actor.doctor_id
    return svc.list_appointments(
        appointment_date=appointment_date,
        department_id=department_id,
        doctor_id=doctor_id,
        patient_id=patient_id,
        appointment_status=appointment_status,
    )


@router.get("/availability/{doctor_id}")
def doctor_availability(
    doctor_id: str,
    date: str = Query(..., description="YYYY-MM-DD"),
    actor: AuthActor = Depends(get_current_actor),
    svc: AppointmentService = Depends(_service),
):
    return svc.get_doctor_availability(doctor_id, date)


@router.post("", status_code=status.HTTP_201_CREATED)
def book_appointment(
    payload: AppointmentCreate,
    actor: AuthActor = Depends(require_roles({"admin", "receptionist", "doctor", "supervisor"})),
    svc: AppointmentService = Depends(_service),
):
    return svc.book_appointment(payload, actor.user_id, actor.full_name)


@router.patch("/{appointment_id}/reschedule")
def reschedule_appointment(
    appointment_id: str,
    payload: AppointmentReschedule,
    actor: AuthActor = Depends(require_roles({"admin", "receptionist", "doctor", "supervisor"})),
    svc: AppointmentService = Depends(_service),
):
    _ensure_doctor_owns_appointment(svc, appointment_id, actor)
    return svc.reschedule_appointment(appointment_id, payload, actor.user_id, actor.full_name)


@router.patch("/{appointment_id}/status")
def update_appointment_status(
    appointment_id: str,
    payload: AppointmentStatusUpdate,
    actor: AuthActor = Depends(require_roles({"admin", "receptionist", "doctor", "nurse", "supervisor"})),
    svc: AppointmentService = Depends(_service),
):
    _ensure_doctor_owns_appointment(svc, appointment_id, actor)
    return svc.update_status(appointment_id, payload, actor.user_id, actor.full_name)
