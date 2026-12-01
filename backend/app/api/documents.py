"""Secure private document & diagnostic report upload/download endpoints (Prompt 9)."""

import os
from pathlib import Path
from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile, status

from app.auth import AuthActor, get_current_actor, require_roles
from app.database import DatabaseManager, get_db
from app.schemas.models import LabReportUpdateRequest
from app.security import rate_limiter, sanitize_filename, validate_uploaded_file_bytes
from app.services.audit_service import AuditService
from app.services.orchestration_service import OrchestrationService

router = APIRouter(prefix="/documents", tags=["Document & File Security"])

SECURE_STORAGE_ROOT = Path(__file__).resolve().parent.parent.parent / "secure_storage"


def _svc(db: DatabaseManager = Depends(get_db)) -> OrchestrationService:
    return OrchestrationService(db)


def _find_report_or_404(svc: OrchestrationService, report_id: str) -> dict:
    rep = next((r for r in svc.list_reports() if r["id"] == report_id), None)
    if not rep:
        raise HTTPException(status_code=404, detail="Diagnostic report not found.")
    return rep


def _authorize_report_access(actor: AuthActor, report: dict, db: DatabaseManager) -> None:
    audit = AuditService(db)
    if not actor.is_staff:
        if not actor.patient_id or report.get("patient_id") != actor.patient_id:
            audit.record(
                actor.user_id,
                actor.full_name,
                "System",
                "System",
                "Blocked unauthorized report download/access",
                "lab_report",
                report["id"],
                {"event_type": "unauthorized_access", "actor_role": actor.role},
                status="Warning",
            )
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Patients may only access their own diagnostic reports.",
            )
        return

    if actor.role not in ("admin", "doctor", "nurse", "supervisor"):
        audit.record(
            actor.user_id,
            actor.full_name,
            "Staff",
            "System",
            "Blocked unauthorized staff role on clinical report",
            "lab_report",
            report["id"],
            {"event_type": "unauthorized_access", "actor_role": actor.role},
            status="Warning",
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Role '{actor.role}' is not authorized to retrieve confidential clinical reports.",
        )

    if actor.role == "doctor" and actor.doctor_id and report.get("doctor_id") and report.get("doctor_id") != actor.doctor_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Doctors may only retrieve reports assigned to their patients.",
        )


@router.post("/reports/{report_id}/upload")
async def upload_report_document(
    report_id: str,
    request: Request,
    file: UploadFile = File(...),
    actor: AuthActor = Depends(require_roles({"admin", "doctor", "nurse", "supervisor"})),
    db: DatabaseManager = Depends(get_db),
    svc: OrchestrationService = Depends(_svc),
):
    client_ip = request.client.host if request.client else "unknown"
    allowed, _, retry = rate_limiter.check(f"doc_up:{actor.user_id}:{client_ip}", max_requests=25, window_seconds=60)
    if not allowed:
        raise HTTPException(status_code=429, detail=f"Upload rate limit exceeded. Retry in {retry}s.")

    report = _find_report_or_404(svc, report_id)
    content = await file.read()
    try:
        safe_name, mime = validate_uploaded_file_bytes(file.filename or "report.pdf", content)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    safe_report_dir = sanitize_filename(report_id)
    target_dir = SECURE_STORAGE_ROOT / "reports" / safe_report_dir
    target_dir.mkdir(parents=True, exist_ok=True)
    target_path = (target_dir / safe_name).resolve()
    if SECURE_STORAGE_ROOT.resolve() not in target_path.parents:
        raise HTTPException(status_code=400, detail="Invalid storage path.")

    target_path.write_bytes(content)
    rel_storage = f"reports/{safe_report_dir}/{safe_name}"

    updated = svc.update_report(
        report_id,
        LabReportUpdateRequest(
            report_status="Report Ready" if report.get("report_status") not in ("Report Ready", "Report Delivered") else None,
            document_name=safe_name,
            storage_path=rel_storage,
        ),
        actor_id=actor.user_id,
        actor_name=actor.full_name,
    )
    AuditService(db).record(
        actor.user_id,
        actor.full_name,
        "Staff",
        "System",
        f"Securely Uploaded Report Document: {safe_name}",
        "lab_report",
        report_id,
        {"event_type": "report_upload", "actor_role": actor.role, "size_bytes": len(content), "mime": mime},
    )
    return {"uploaded": True, "document_name": safe_name, "mime": mime, "size_bytes": len(content), "report": updated}


@router.get("/reports/{report_id}/download")
def download_report_document(
    report_id: str,
    actor: AuthActor = Depends(get_current_actor),
    db: DatabaseManager = Depends(get_db),
    svc: OrchestrationService = Depends(_svc),
):
    report = _find_report_or_404(svc, report_id)
    _authorize_report_access(actor, report, db)

    rel_path = str(report.get("storage_path") or "").lstrip("/\\")
    if not rel_path:
        raise HTTPException(status_code=404, detail="No document uploaded for this report yet.")

    candidate = (SECURE_STORAGE_ROOT / rel_path).resolve()
    if SECURE_STORAGE_ROOT.resolve() not in candidate.parents or not candidate.is_file():
        raise HTTPException(status_code=404, detail="Private report file not found in secure storage.")

    data = candidate.read_bytes()
    safe_name = sanitize_filename(report.get("document_name") or candidate.name)
    _, ext = os.path.splitext(safe_name.lower())
    mime_map = {
        ".pdf": "application/pdf",
        ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".txt": "text/plain; charset=utf-8",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
    }
    AuditService(db).record(
        actor.user_id,
        actor.full_name,
        "Staff" if actor.is_staff else "System",
        "System",
        f"Downloaded Report Document: {safe_name}",
        "lab_report",
        report_id,
        {"event_type": "report_access", "actor_role": actor.role},
    )
    return Response(
        content=data,
        media_type=mime_map.get(ext, "application/octet-stream"),
        headers={
            "Content-Disposition": f'attachment; filename="{safe_name}"',
            "X-Content-Type-Options": "nosniff",
        },
    )
