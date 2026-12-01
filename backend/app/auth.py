from dataclasses import dataclass
from typing import Iterable, Optional
from fastapi import Depends, Header, HTTPException, WebSocket, status
import jwt

from app.config import get_settings
from app.database import DatabaseManager, get_db, safe_uuid
from app.services.audit_service import AuditService

VALID_ROLES = {"admin", "receptionist", "doctor", "nurse", "supervisor", "patient"}
STAFF_ROLES = {"admin", "receptionist", "doctor", "nurse", "supervisor"}


@dataclass
class AuthActor:
    user_id: str
    email: str
    role: str
    full_name: str
    patient_id: Optional[str] = None
    doctor_id: Optional[str] = None

    @property
    def is_staff(self) -> bool:
        return self.role in STAFF_ROLES


def _audit_security_rejection(db: DatabaseManager, actor_id: Optional[str], actor_name: str, action: str, details: dict) -> None:
    try:
        AuditService(db).record(
            actor_id=actor_id,
            actor_name=actor_name,
            actor_type="System",
            category="System",
            action=action,
            resource_type="security",
            resource_id="access_control",
            details=details,
            status="Warning",
        )
    except Exception:
        pass


def resolve_bearer_token(token: str, db: Optional[DatabaseManager] = None) -> AuthActor:
    """Validate a Supabase JWT access token (HS256 via secret or Supabase GoTrue introspection)."""
    settings = get_settings()
    db = db or get_db()
    user_id: Optional[str] = None
    email = ""
    user_meta: dict = {}
    app_meta: dict = {}

    if settings.supabase_jwt_secret:
        try:
            payload = jwt.decode(
                token,
                settings.supabase_jwt_secret,
                algorithms=["HS256"],
                audience="authenticated",
            )
            user_id = str(payload.get("sub"))
            email = str(payload.get("email") or "")
            user_meta = payload.get("user_metadata") or {}
            app_meta = payload.get("app_metadata") or {}
        except jwt.PyJWTError:
            user_id = None

    if user_id is None and db.mode == "supabase":
        try:
            user_resp = db.supabase.auth.get_user(token)
            if user_resp and user_resp.user:
                u = user_resp.user
                user_id = str(u.id)
                email = str(u.email or "")
                user_meta = u.user_metadata or {}
                app_meta = u.app_metadata or {}
        except Exception as exc:
            _audit_security_rejection(db, None, "Anonymous", "Rejected invalid session token", {"event_type": "auth_token_rejected"})
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired authentication session.",
            ) from exc

    if user_id is None:
        _audit_security_rejection(db, None, "Anonymous", "Rejected invalid or expired token", {"event_type": "auth_token_rejected"})
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token.",
        )

    # Resolve authoritative role from database profiles table (default lowest privilege 'patient')
    role = str(app_meta.get("role") or "patient").lower()
    full_name = str(user_meta.get("full_name") or email or "User")
    doctor_id: Optional[str] = app_meta.get("doctor_id")
    patient_id: Optional[str] = app_meta.get("patient_id") or user_meta.get("patient_id")

    uid = safe_uuid(user_id)
    if db.mode == "supabase" and uid:
        try:
            prof = db.supabase.table("profiles").select("role, full_name").eq("id", uid).execute()
            if prof.data:
                role = str(prof.data[0].get("role") or role).lower()
                full_name = str(prof.data[0].get("full_name") or full_name)
        except Exception:
            pass

    if role not in VALID_ROLES:
        role = "patient"

    return AuthActor(
        user_id=user_id,
        email=email,
        role=role,
        full_name=full_name,
        patient_id=patient_id,
        doctor_id=doctor_id,
    )


def get_current_actor(
    authorization: Optional[str] = Header(default=None),
    x_demo_role: Optional[str] = Header(default=None),
    x_demo_user_id: Optional[str] = Header(default=None),
    x_demo_patient_id: Optional[str] = Header(default=None),
    x_demo_doctor_id: Optional[str] = Header(default=None),
    db: DatabaseManager = Depends(get_db),
) -> AuthActor:
    """
    Validates Supabase JWT Bearer tokens.
    In local development/test mode (MEDIFLOW_ENV != 'production'), supports explicit demo role headers.
    """
    settings = get_settings()

    if authorization is not None:
        if not authorization.lower().startswith("bearer "):
            _audit_security_rejection(db, None, "Anonymous", "Malformed Authorization header", {"event_type": "auth_token_rejected"})
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid authorization scheme.",
            )
        token = authorization.split(" ", 1)[1].strip()
        if not token:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Missing Bearer token.",
            )
        return resolve_bearer_token(token, db)

    if settings.mediflow_env == "production":
        _audit_security_rejection(db, None, "Anonymous", "Unauthenticated API access blocked", {"event_type": "unauthorized_access"})
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
        )

    # Local dev/test fallback: require explicit role or default local demo supervisor
    role = (x_demo_role or "supervisor").lower()
    if role not in VALID_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Unsupported role.",
        )

    return AuthActor(
        user_id=x_demo_user_id or "staff-demo-001",
        email="jordan.hale@stjude-demo.org",
        role=role,
        full_name="Dr. Jordan Hale" if role in STAFF_ROLES else "Patient User",
        patient_id=x_demo_patient_id,
        doctor_id=x_demo_doctor_id,
    )


def get_optional_actor(
    authorization: Optional[str] = Header(default=None),
    x_demo_role: Optional[str] = Header(default=None),
    x_demo_user_id: Optional[str] = Header(default=None),
    x_demo_patient_id: Optional[str] = Header(default=None),
    x_demo_doctor_id: Optional[str] = Header(default=None),
    db: DatabaseManager = Depends(get_db),
) -> Optional[AuthActor]:
    """
    Returns an AuthActor if valid Bearer auth (or local dev demo headers) is provided.
    Returns None in production when Authorization is omitted (for public patient reception endpoints),
    while still rejecting malformed or invalid Bearer tokens with 401.
    """
    settings = get_settings()
    if authorization is not None or settings.mediflow_env != "production":
        return get_current_actor(
            authorization=authorization,
            x_demo_role=x_demo_role,
            x_demo_user_id=x_demo_user_id,
            x_demo_patient_id=x_demo_patient_id,
            x_demo_doctor_id=x_demo_doctor_id,
            db=db,
        )
    return None


async def authenticate_websocket(
    websocket: WebSocket,
    db: DatabaseManager,
    allow_public_patient: bool = False,
) -> AuthActor:
    """
    Authenticate WebSocket connections via Authorization header, initial JSON auth frame,
    public patient reception handshake (when explicitly allowed), or dev demo headers.
    Never accepts tokens in URL query parameters.
    """
    import asyncio
    import json

    settings = get_settings()
    if "token" in websocket.query_params:
        await websocket.close(code=1008, reason="Authentication tokens are not permitted in URL parameters.")
        raise PermissionError("Token in WebSocket URL rejected")

    auth_hdr = websocket.headers.get("authorization")
    if auth_hdr and auth_hdr.lower().startswith("bearer "):
        tok = auth_hdr.split(" ", 1)[1].strip()
        return resolve_bearer_token(tok, db)

    demo_role = (websocket.headers.get("x-demo-role") or "").strip().lower()
    if demo_role in VALID_ROLES and settings.mediflow_env != "production":
        return AuthActor(
            user_id=websocket.headers.get("x-demo-user-id") or "ws-demo-user",
            email="voice@stjude-demo.org",
            role=demo_role,
            full_name="Voice Operator" if demo_role in STAFF_ROLES else "Patient Caller",
            patient_id=websocket.headers.get("x-demo-patient-id"),
            doctor_id=websocket.headers.get("x-demo-doctor-id"),
        )

    await websocket.accept()
    # Allow client (especially browsers where headers cannot be customized) to send {"type": "auth", ...} as initial frame
    try:
        raw_first = await asyncio.wait_for(websocket.receive_text(), timeout=0.3 if settings.mediflow_env != "production" else 1.2)
        msg = json.loads(raw_first)
        if isinstance(msg, dict) and msg.get("type") == "auth":
            tok = str(msg.get("token") or "").strip()
            if tok:
                return resolve_bearer_token(tok, db)
            if allow_public_patient and str(msg.get("mode") or "").lower() == "patient":
                return AuthActor(
                    user_id="public-patient-caller",
                    email="patient.caller@public.mediflow",
                    role="patient",
                    full_name="Patient Caller",
                    patient_id=None,
                )
            await websocket.close(code=1008, reason="Empty WebSocket auth token.")
            raise PermissionError("Empty WebSocket auth token")
    except PermissionError:
        raise
    except HTTPException as exc:
        await websocket.close(code=1008, reason=exc.detail)
        raise PermissionError(exc.detail) from exc
    except Exception:
        pass

    if settings.mediflow_env == "production":
        await websocket.close(code=1008, reason="Authentication required for Live Voice WebSocket.")
        raise PermissionError("Unauthenticated production WebSocket rejected")

    return AuthActor(
        user_id="ws-demo-supervisor",
        email="voice@stjude-demo.org",
        role="supervisor",
        full_name="Voice Desk",
    )


def require_roles(allowed_roles: Iterable[str]):
    allowed = set(allowed_roles)

    def _dependency(
        actor: AuthActor = Depends(get_current_actor),
        db: DatabaseManager = Depends(get_db),
    ) -> AuthActor:
        if actor.role not in allowed:
            _audit_security_rejection(
                db,
                actor.user_id,
                actor.full_name,
                "Blocked unauthorized role operation",
                {"event_type": "unauthorized_access", "actor_role": actor.role, "allowed_roles": sorted(allowed)},
            )
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role '{actor.role}' is not authorized for this hospital operation.",
            )
        return actor

    return _dependency


require_staff = require_roles(STAFF_ROLES)
