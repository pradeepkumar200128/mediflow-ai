from typing import Optional, Set
from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.auth import AuthActor, get_current_actor, require_roles
from app.database import DatabaseManager, get_db
from app.schemas.models import PatientCreate, PatientUpdate, PatientVerifyRequest
from app.security import apply_patient_privacy
from app.services.appointment_service import AppointmentService
from app.services.audit_service import AuditService
from app.services.journey_service import JourneyService
from app.services.patient_service import PatientService

router = APIRouter(prefix="/patients", tags=["Patients"])


def _service(db: DatabaseManager = Depends(get_db)) -> PatientService:
    return PatientService(db, AuditService(db))


def _assigned_patient_ids_for_doctor(db: DatabaseManager, doctor_id: str) -> Set[str]:
    audit = AuditService(db)
    apts = AppointmentService(db, audit, JourneyService(db, audit)).list_appointments(doctor_id=doctor_id)
    return {str(a["patient_id"]) for a in apts if a.get("patient_id")}


@router.get("")
def list_patients(
    search: Optional[str] = Query(default=None),
    verification_status: Optional[str] = Query(default=None),
    department: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(get_current_actor),
    db: DatabaseManager = Depends(get_db),
    svc: PatientService = Depends(_service),
):
    if not actor.is_staff:
        if not actor.patient_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Staff privileges required.")
        detail = svc.get_patient_detail(actor.patient_id)
        return [apply_patient_privacy(detail, actor.role)]

    rows = svc.list_patients(search=search, verification_status=verification_status, department=department)
    if actor.role == "doctor" and actor.doctor_id:
        allowed_pids = _assigned_patient_ids_for_doctor(db, actor.doctor_id)
        rows = [r for r in rows if r["id"] in allowed_pids]

    return [apply_patient_privacy(r, actor.role) for r in rows]


@router.get("/{patient_id}")
def get_patient(
    patient_id: str,
    actor: AuthActor = Depends(get_current_actor),
    db: DatabaseManager = Depends(get_db),
    svc: PatientService = Depends(_service),
):
    audit = AuditService(db)
    if not actor.is_staff and actor.patient_id != patient_id:
        audit.record(
            actor.user_id,
            actor.full_name,
            "System",
            "System",
            "Blocked cross-patient record access",
            "patient",
            patient_id,
            {"event_type": "unauthorized_access", "actor_role": actor.role},
            status="Warning",
        )
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Patients cannot access other patients' records.")

    if actor.role == "doctor" and actor.doctor_id:
        allowed_pids = _assigned_patient_ids_for_doctor(db, actor.doctor_id)
        if patient_id not in allowed_pids:
            audit.record(
                actor.user_id,
                actor.full_name,
                "Staff",
                "System",
                "Blocked unassigned doctor patient access",
                "patient",
                patient_id,
                {"event_type": "unauthorized_access", "actor_role": actor.role, "doctor_id": actor.doctor_id},
                status="Warning",
            )
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Doctors may only access records of patients assigned to their consultations.",
            )

    detail = svc.get_patient_detail(patient_id)
    audit.record(
        actor.user_id,
        actor.full_name,
        "Staff" if actor.is_staff else "System",
        "System",
        "Viewed Patient Record",
        "patient",
        patient_id,
        {"event_type": "patient_access", "actor_role": actor.role},
    )
    return apply_patient_privacy(detail, actor.role)


@router.post("", status_code=status.HTTP_201_CREATED)
def create_patient(
    payload: PatientCreate,
    actor: AuthActor = Depends(require_roles({"admin", "receptionist", "supervisor"})),
    svc: PatientService = Depends(_service),
):
    return svc.create_patient(payload, actor.user_id, actor.full_name)


@router.patch("/{patient_id}")
def update_patient(
    patient_id: str,
    payload: PatientUpdate,
    actor: AuthActor = Depends(require_roles({"admin", "receptionist", "doctor", "nurse", "supervisor"})),
    db: DatabaseManager = Depends(get_db),
    svc: PatientService = Depends(_service),
):
    if actor.role == "doctor" and actor.doctor_id:
        allowed_pids = _assigned_patient_ids_for_doctor(db, actor.doctor_id)
        if patient_id not in allowed_pids:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Doctors may only update records of patients assigned to their consultations.",
            )
    return svc.update_patient(patient_id, payload, actor.user_id, actor.full_name)


@router.post("/{patient_id}/verify")
def verify_patient(
    patient_id: str,
    payload: PatientVerifyRequest,
    actor: AuthActor = Depends(require_roles({"admin", "receptionist", "supervisor"})),
    svc: PatientService = Depends(_service),
):
    return svc.verify_patient(patient_id, payload.verification_status, actor.user_id, actor.full_name)
