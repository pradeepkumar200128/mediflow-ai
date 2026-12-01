from typing import Literal, Optional
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field

from app.auth import AuthActor, VALID_ROLES, get_current_actor, require_roles
from app.database import DatabaseManager, get_db, safe_uuid, utc_now_iso
from app.security import rate_limiter
from app.services.audit_service import AuditService

router = APIRouter(prefix="/auth", tags=["Authentication & Profiles"])


class ProfileSyncRequest(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    role: Optional[str] = None
    department: Optional[str] = "Outpatient Reception"
    phone: Optional[str] = ""


class AdminRoleUpdateRequest(BaseModel):
    role: Literal["admin", "receptionist", "doctor", "nurse", "supervisor", "patient"]
    department: Optional[str] = None


class AuthSecurityEventRequest(BaseModel):
    event_type: Literal["auth_login_success", "auth_login_failed", "auth_logout", "auth_password_reset_requested"]
    email_masked: Optional[str] = ""
    outcome: Literal["Success", "Warning"] = "Success"
    note: Optional[str] = ""


@router.get("/me")
def get_my_profile(
    actor: AuthActor = Depends(get_current_actor),
    db: DatabaseManager = Depends(get_db),
):
    uid = safe_uuid(actor.user_id)
    if db.mode == "supabase" and uid:
        res = db.supabase.table("profiles").select("id, full_name, email, role, department, created_at").eq("id", uid).execute()
        if res.data:
            return res.data[0]
    return {
        "id": actor.user_id,
        "full_name": actor.full_name,
        "email": actor.email,
        "role": actor.role,
    }


@router.post("/sync-profile")
def sync_profile(
    payload: ProfileSyncRequest,
    actor: AuthActor = Depends(get_current_actor),
    db: DatabaseManager = Depends(get_db),
):
    """
    Synchronizes profile metadata safely.
    SECURITY: Never permits ordinary callers to assign or elevate their own privileged role.
    Only existing administrators may set roles during profile creation; self-registered users default to 'patient'.
    """
    audit = AuditService(db)
    uid = safe_uuid(actor.user_id)

    requested_role = (payload.role or "").strip().lower()
    if requested_role and requested_role not in VALID_ROLES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid role.")
    if requested_role and actor.role != "admin":
        audit.record(
            actor.user_id,
            actor.full_name,
            "Staff" if actor.is_staff else "System",
            "System",
            "Blocked self-role elevation attempt",
            "profile",
            uid or actor.user_id,
            {
                "event_type": "unauthorized_access",
                "actor_role": actor.role,
                "attempted_role": requested_role,
            },
            status="Warning",
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Users cannot assign or elevate their own hospital role. Administrator approval required.",
        )

    if not uid:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authenticated user UUID required to sync profile.",
        )

    existing_role: Optional[str] = None
    if db.mode == "supabase":
        res_ex = db.supabase.table("profiles").select("role").eq("id", uid).execute()
        if res_ex.data:
            existing_role = str(res_ex.data[0].get("role") or "patient").lower()
    else:
        with db.read_conn() as conn:
            row = conn.execute("SELECT role FROM profiles WHERE id = ?", (uid,)).fetchone()
            if row:
                existing_role = str(row["role"]).lower()

    if requested_role and actor.role != "admin" and requested_role != (existing_role or "patient"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Users cannot assign or elevate their own hospital role. Administrator approval required.",
        )

    assigned_role = requested_role if (requested_role and actor.role == "admin") else (existing_role or "patient")

    record = {
        "id": uid,
        "full_name": payload.full_name.strip(),
        "email": actor.email,
        "phone": payload.phone or "",
        "role": assigned_role,
        "department": payload.department or "Outpatient Reception",
    }

    if db.mode == "supabase":
        res = db.supabase.table("profiles").upsert(record, on_conflict="id").execute()
        return res.data[0] if res.data else record

    now = utc_now_iso()
    with db.transaction() as tx:
        tx.execute(
            """
            INSERT OR REPLACE INTO profiles (id, full_name, email, phone, role, department, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (uid, record["full_name"], record["email"], record["phone"], assigned_role, record["department"], now),
        )
    return record


@router.post("/users/{user_id}/role")
def admin_update_user_role(
    user_id: str,
    payload: AdminRoleUpdateRequest,
    actor: AuthActor = Depends(require_roles({"admin"})),
    db: DatabaseManager = Depends(get_db),
):
    uid = safe_uuid(user_id)
    if not uid:
        raise HTTPException(status_code=400, detail="Valid user UUID is required.")

    if db.mode == "supabase":
        res = db.supabase.table("profiles").update(
            {"role": payload.role, **({"department": payload.department} if payload.department else {})}
        ).eq("id", uid).execute()
        if not res.data:
            raise HTTPException(status_code=404, detail="Target user profile not found.")
        updated = res.data[0]
    else:
        with db.transaction() as tx:
            row = tx.execute("SELECT * FROM profiles WHERE id = ?", (uid,)).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Target user profile not found.")
            tx.execute(
                "UPDATE profiles SET role = ?, department = COALESCE(?, department) WHERE id = ?",
                (payload.role, payload.department, uid),
            )
            updated = dict(tx.execute("SELECT * FROM profiles WHERE id = ?", (uid,)).fetchone())

    AuditService(db).record(
        actor.user_id,
        actor.full_name,
        "Staff",
        "System",
        f"Updated User Role to {payload.role}",
        "profile",
        uid,
        {"event_type": "role_change", "actor_role": actor.role, "new_role": payload.role},
    )
    return updated


@router.post("/security-event")
def record_auth_security_event(
    payload: AuthSecurityEventRequest,
    request: Request,
    db: DatabaseManager = Depends(get_db),
):
    client_ip = request.client.host if request.client else "unknown"
    allowed, _, retry = rate_limiter.check(f"auth_evt:{client_ip}", max_requests=30, window_seconds=60)
    if not allowed:
        raise HTTPException(status_code=429, detail=f"Too many authentication telemetry requests. Retry in {retry}s.")

    action_map = {
        "auth_login_success": "User Signed In",
        "auth_login_failed": "Failed Login Attempt",
        "auth_logout": "User Signed Out",
        "auth_password_reset_requested": "Password Reset Requested",
    }
    AuditService(db).record(
        None,
        payload.email_masked or "Auth Portal User",
        "System",
        "System",
        action_map[payload.event_type],
        "authentication",
        payload.email_masked or client_ip,
        {"event_type": payload.event_type, "note": (payload.note or "")[:200]},
        status=payload.outcome,
    )
    return {"recorded": True, "event_type": payload.event_type}
