from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status

from app.auth import AuthActor, require_roles, require_staff
from app.database import DatabaseManager, get_db
from app.services.analytics_service import AnalyticsService

router = APIRouter(prefix="/analytics", tags=["Enterprise Analytics & Reports"])


def _svc(db: DatabaseManager = Depends(get_db)) -> AnalyticsService:
    return AnalyticsService(db)


@router.get("/overview")
def analytics_overview(
    date_range: str = Query(default="today"),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    department_id: Optional[str] = Query(default=None),
    doctor_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(require_staff),
    svc: AnalyticsService = Depends(_svc),
):
    return svc.get_hospital_overview(
        date_range=date_range,
        start_date=start_date,
        end_date=end_date,
        department_id=department_id,
        doctor_id=doctor_id,
        actor_role=actor.role,
    )


@router.get("/doctors")
def analytics_doctors(
    date_range: str = Query(default="7d"),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    department_id: Optional[str] = Query(default=None),
    doctor_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(require_roles(["admin", "supervisor", "doctor"])),
    svc: AnalyticsService = Depends(_svc),
):
    return svc.get_doctor_performance(
        date_range=date_range,
        start_date=start_date,
        end_date=end_date,
        department_id=department_id,
        doctor_id=doctor_id,
    )


@router.get("/departments")
def analytics_departments(
    date_range: str = Query(default="7d"),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    department_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(require_staff),
    svc: AnalyticsService = Depends(_svc),
):
    return svc.get_department_analytics(
        date_range=date_range,
        start_date=start_date,
        end_date=end_date,
        department_id=department_id,
    )


@router.get("/queues")
def analytics_queues(
    date_range: str = Query(default="today"),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    department_id: Optional[str] = Query(default=None),
    doctor_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(require_staff),
    svc: AnalyticsService = Depends(_svc),
):
    include_emerg = actor.role in ("admin", "supervisor", "doctor", "nurse")
    return svc.get_queue_analytics(
        date_range=date_range,
        start_date=start_date,
        end_date=end_date,
        department_id=department_id,
        doctor_id=doctor_id,
        include_emergency_cases=include_emerg,
    )


@router.get("/financial")
def analytics_financial(
    date_range: str = Query(default="30d"),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    department_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(require_roles(["admin"])),
    svc: AnalyticsService = Depends(_svc),
):
    return svc.get_financial_analytics(
        date_range=date_range,
        start_date=start_date,
        end_date=end_date,
        department_id=department_id,
    )


@router.get("/patient-flow")
def analytics_patient_flow(
    date_range: str = Query(default="30d"),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    department_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(require_roles(["admin", "supervisor", "nurse", "doctor"])),
    svc: AnalyticsService = Depends(_svc),
):
    return svc.get_patient_flow_analytics(
        date_range=date_range,
        start_date=start_date,
        end_date=end_date,
        department_id=department_id,
    )


@router.get("/ai-insights")
def analytics_ai_insights(
    date_range: str = Query(default="7d"),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    department_id: Optional[str] = Query(default=None),
    doctor_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(require_roles(["admin", "supervisor"])),
    svc: AnalyticsService = Depends(_svc),
):
    return svc.get_ai_operational_insights(
        date_range=date_range,
        start_date=start_date,
        end_date=end_date,
        department_id=department_id,
        doctor_id=doctor_id,
        force_refresh=False,
    )


@router.post("/ai-insights/refresh")
def analytics_ai_insights_refresh(
    date_range: str = Query(default="7d"),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    department_id: Optional[str] = Query(default=None),
    doctor_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(require_roles(["admin", "supervisor"])),
    svc: AnalyticsService = Depends(_svc),
):
    return svc.get_ai_operational_insights(
        date_range=date_range,
        start_date=start_date,
        end_date=end_date,
        department_id=department_id,
        doctor_id=doctor_id,
        force_refresh=True,
    )


@router.get("/export")
def analytics_export(
    report_type: str = Query(default="overview"),
    export_format: str = Query(default="csv"),
    date_range: str = Query(default="7d"),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    department_id: Optional[str] = Query(default=None),
    doctor_id: Optional[str] = Query(default=None),
    actor: AuthActor = Depends(require_staff),
    svc: AnalyticsService = Depends(_svc),
):
    rt = report_type.strip().lower()
    if rt == "billing" and actor.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Financial billing reports are restricted to administrators.",
        )
    if rt == "doctors" and actor.role not in ("admin", "supervisor", "doctor"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Doctor performance exports require admin, supervisor, or doctor authorization.",
        )
    if rt == "patient_flow" and actor.role not in ("admin", "supervisor", "nurse", "doctor"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Patient flow exports require clinical or supervisory authorization.",
        )

    payload, media_type, filename = svc.build_report_export(
        report_type=rt,
        export_format=export_format,
        date_range=date_range,
        start_date=start_date,
        end_date=end_date,
        department_id=department_id,
        doctor_id=doctor_id,
        actor_role=actor.role,
    )
    return Response(
        content=payload,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
