from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.auth import AuthActor, get_current_actor, require_roles, require_staff
from app.database import DatabaseManager, get_db
from app.schemas.models import (
    BillingCreateRequest,
    BillingUpdateRequest,
    CheckInCorrectionRequest,
    CheckInCreateRequest,
    FollowUpScheduleRequest,
    LabReportCreateRequest,
    LabReportUpdateRequest,
    QueueCallNextRequest,
    QueueReassignRequest,
    QueueStatusUpdateRequest,
)
from app.services.orchestration_service import OrchestrationService

router = APIRouter(prefix="/orchestration", tags=["Patient Journey Orchestration"])


def _svc(db: DatabaseManager = Depends(get_db)) -> OrchestrationService:
    return OrchestrationService(db)


# --- 1. STAFF & PATIENT DASHBOARDS ---


@router.get("/staff-overview")
def staff_orchestration_overview(
    actor: AuthActor = Depends(require_staff),
    svc: OrchestrationService = Depends(_svc),
):
    return svc.get_staff_orchestration_overview()


@router.get("/patient-dashboard")
def patient_portal_dashboard(
    patient_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(get_current_actor),
    svc: OrchestrationService = Depends(_svc),
):
    target_pid = patient_id
    if not actor.is_staff:
        if not actor.patient_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Patient account is not linked to a verified patient record.")
        if target_pid and target_pid != actor.patient_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Patients may only access their own journey records.")
        target_pid = actor.patient_id
    if not target_pid:
        raise HTTPException(status_code=400, detail="patient_id is required.")
    return svc.get_patient_portal_dashboard(target_pid)


# --- 2. SMART HOSPITAL CHECK-IN ---


@router.get("/checkins/search")
def search_checkin_candidates(
    q: str = Query(default=""),
    actor: AuthActor = Depends(require_roles(["admin", "receptionist", "nurse", "doctor", "supervisor"])),
    svc: OrchestrationService = Depends(_svc),
):
    return svc.search_checkin_candidates(q)


@router.get("/checkins")
def list_checkins(
    patient_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(get_current_actor),
    svc: OrchestrationService = Depends(_svc),
):
    if not actor.is_staff:
        if not actor.patient_id or (patient_id and patient_id != actor.patient_id):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access restricted.")
        patient_id = actor.patient_id
    return svc.list_checkins(patient_id=patient_id)


@router.post("/checkins", status_code=status.HTTP_201_CREATED)
def create_checkin(
    payload: CheckInCreateRequest,
    actor: AuthActor = Depends(require_roles(["admin", "receptionist", "nurse", "doctor", "supervisor"])),
    svc: OrchestrationService = Depends(_svc),
):
    if payload.priority_level == "Emergency" and actor.role not in ("admin", "supervisor", "doctor"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only doctors, supervisors, or admins may override Emergency queue priority.",
        )
    return svc.create_checkin(payload, actor.user_id, actor.full_name)


@router.patch("/checkins/{checkin_id}")
def correct_checkin(
    checkin_id: str,
    payload: CheckInCorrectionRequest,
    actor: AuthActor = Depends(require_roles(["admin", "receptionist", "supervisor"])),
    svc: OrchestrationService = Depends(_svc),
):
    return svc.correct_checkin(checkin_id, payload, actor.user_id, actor.full_name)


# --- 3. INTELLIGENT QUEUE MANAGEMENT ---


@router.get("/queues")
def list_queues(
    department_id: Optional[str] = Query(default=None),
    doctor_id: Optional[str] = Query(default=None),
    queue_date: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(get_current_actor),
    svc: OrchestrationService = Depends(_svc),
):
    rows = svc.list_queues(department_id=department_id, doctor_id=doctor_id, queue_date=queue_date)
    if not actor.is_staff:
        if not actor.patient_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access restricted.")
        return [r for r in rows if r.get("patient_id") == actor.patient_id]
    return rows


@router.post("/queues/call-next")
def call_next_patient(
    payload: QueueCallNextRequest,
    actor: AuthActor = Depends(require_roles(["admin", "receptionist", "doctor", "nurse", "supervisor"])),
    svc: OrchestrationService = Depends(_svc),
):
    return svc.call_next_patient(payload, actor.user_id, actor.full_name)


@router.patch("/queues/{queue_id}/status")
def update_queue_status(
    queue_id: str,
    payload: QueueStatusUpdateRequest,
    actor: AuthActor = Depends(require_roles(["admin", "receptionist", "doctor", "nurse", "supervisor"])),
    svc: OrchestrationService = Depends(_svc),
):
    return svc.update_queue_status(queue_id, payload, actor.user_id, actor.full_name)


@router.patch("/queues/{queue_id}/reassign")
def reassign_queue_entry(
    queue_id: str,
    payload: QueueReassignRequest,
    actor: AuthActor = Depends(require_roles(["admin", "receptionist", "doctor", "supervisor"])),
    svc: OrchestrationService = Depends(_svc),
):
    if payload.priority_level == "Emergency" and actor.role not in ("admin", "supervisor", "doctor"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only doctors, supervisors, or admins may assign Emergency priority.",
        )
    return svc.reassign_queue_entry(queue_id, payload, actor.user_id, actor.full_name)


# --- 4. BILLING STATUS MANAGEMENT ---


@router.get("/billing")
def list_bills(
    patient_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(get_current_actor),
    svc: OrchestrationService = Depends(_svc),
):
    if not actor.is_staff:
        if not actor.patient_id or (patient_id and patient_id != actor.patient_id):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access restricted.")
        patient_id = actor.patient_id
    elif actor.role not in ("admin", "receptionist", "supervisor"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Role '{actor.role}' is not authorized to access patient billing records.",
        )
    return svc.list_bills(patient_id=patient_id)


@router.post("/billing", status_code=status.HTTP_201_CREATED)
def create_bill(
    payload: BillingCreateRequest,
    actor: AuthActor = Depends(require_roles(["admin", "receptionist", "supervisor"])),
    svc: OrchestrationService = Depends(_svc),
):
    return svc.create_bill(payload, actor.user_id, actor.full_name)


@router.patch("/billing/{bill_id}")
def update_bill(
    bill_id: str,
    payload: BillingUpdateRequest,
    actor: AuthActor = Depends(require_roles(["admin", "receptionist", "supervisor"])),
    svc: OrchestrationService = Depends(_svc),
):
    return svc.update_bill(bill_id, payload, actor.user_id, actor.full_name)


# --- 5. LABORATORY & REPORT TRACKING ---


@router.get("/reports")
def list_reports(
    patient_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(get_current_actor),
    svc: OrchestrationService = Depends(_svc),
):
    if not actor.is_staff:
        if not actor.patient_id or (patient_id and patient_id != actor.patient_id):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access restricted to authorized patients only.")
        patient_id = actor.patient_id
    elif actor.role not in ("admin", "doctor", "nurse", "supervisor"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Role '{actor.role}' is not authorized to view confidential diagnostic reports.",
        )
    rows = svc.list_reports(patient_id=patient_id)
    if actor.role == "doctor" and actor.doctor_id:
        rows = [r for r in rows if not r.get("doctor_id") or r.get("doctor_id") == actor.doctor_id]
    return rows


@router.post("/reports", status_code=status.HTTP_201_CREATED)
def create_report(
    payload: LabReportCreateRequest,
    actor: AuthActor = Depends(require_roles(["admin", "doctor", "nurse", "supervisor"])),
    svc: OrchestrationService = Depends(_svc),
):
    return svc.create_report(payload, actor.user_id, actor.full_name)


@router.patch("/reports/{report_id}")
def update_report(
    report_id: str,
    payload: LabReportUpdateRequest,
    actor: AuthActor = Depends(require_roles(["admin", "doctor", "nurse", "supervisor"])),
    svc: OrchestrationService = Depends(_svc),
):
    return svc.update_report(report_id, payload, actor.user_id, actor.full_name)


# --- 6. FOLLOW-UP COORDINATION ---


@router.get("/followups")
def list_followups(
    patient_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(get_current_actor),
    svc: OrchestrationService = Depends(_svc),
):
    if not actor.is_staff:
        if not actor.patient_id or (patient_id and patient_id != actor.patient_id):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access restricted.")
        patient_id = actor.patient_id
    return svc.list_followups(patient_id=patient_id)


@router.post("/followups", status_code=status.HTTP_201_CREATED)
def schedule_followup(
    payload: FollowUpScheduleRequest,
    actor: AuthActor = Depends(require_roles(["admin", "receptionist", "doctor", "nurse", "supervisor"])),
    svc: OrchestrationService = Depends(_svc),
):
    return svc.schedule_followup(payload, actor.user_id, actor.full_name)
