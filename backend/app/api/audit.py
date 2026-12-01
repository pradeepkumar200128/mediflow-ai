from typing import Optional
from fastapi import APIRouter, Depends, Query

from app.auth import AuthActor, require_roles, require_staff
from app.database import DatabaseManager, get_db
from app.services.audit_service import AuditService

router = APIRouter(tags=["Audit & Security Monitoring"])


@router.get("/audit")
def list_audit_logs(
    category: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=None),
    user: Optional[str] = Query(default=None),
    role: Optional[str] = Query(default=None),
    event_type: Optional[str] = Query(default=None),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    actor: AuthActor = Depends(require_roles({"admin", "supervisor"})),
    db: DatabaseManager = Depends(get_db),
):
    return AuditService(db).list_logs(
        category=category,
        status=status,
        search=search,
        user=user,
        role=role,
        event_type=event_type,
        start_date=start_date,
        end_date=end_date,
        limit=limit,
    )


@router.get("/security/summary")
def get_security_summary(
    limit: int = Query(default=200, ge=10, le=500),
    actor: AuthActor = Depends(require_roles({"admin", "supervisor"})),
    db: DatabaseManager = Depends(get_db),
):
    return AuditService(db).get_security_summary(limit=limit)


@router.get("/notifications")
def list_notifications(
    actor: AuthActor = Depends(require_staff),
    db: DatabaseManager = Depends(get_db),
):
    if db.mode == "supabase":
        return db.supabase.table("notifications").select("*").order("created_at", desc=True).execute().data or []
    with db.read_conn() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM notifications ORDER BY created_at DESC").fetchall()]


@router.post("/notifications/read-all")
def mark_all_notifications_read(
    actor: AuthActor = Depends(require_staff),
    db: DatabaseManager = Depends(get_db),
):
    if db.mode == "supabase":
        db.supabase.table("notifications").update({"delivery_status": "read"}).eq("delivery_status", "unread").execute()
        return {"status": "ok"}
    with db.transaction() as tx:
        tx.execute("UPDATE notifications SET delivery_status = 'read' WHERE delivery_status = 'unread'")
    return {"status": "ok"}


@router.post("/notifications/{notification_id}/read")
def mark_notification_read(
    notification_id: str,
    actor: AuthActor = Depends(require_staff),
    db: DatabaseManager = Depends(get_db),
):
    if db.mode == "supabase":
        res = db.supabase.table("notifications").update({"delivery_status": "read"}).eq("id", notification_id).execute()
        return res.data[0] if res.data else {"status": "ok"}
    with db.transaction() as tx:
        tx.execute("UPDATE notifications SET delivery_status = 'read' WHERE id = ?", (notification_id,))
    return {"id": notification_id, "delivery_status": "read"}
