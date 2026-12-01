"""Enterprise security utilities, PII masking, input sanitization, HTTP security headers, and rate limiting."""

import logging
import os
import re
import threading
import time
from collections import defaultdict, deque
from typing import Any, Deque, Dict, Optional, Tuple

from fastapi import Request, Response
from starlette.middleware.base import BaseHTTPMiddleware

logger = logging.getLogger("mediflow.security")

MAX_REQUEST_BODY_BYTES = 6 * 1024 * 1024  # 6 MB
MAX_DOCUMENT_BYTES = 5 * 1024 * 1024      # 5 MB

ALLOWED_DOC_EXTENSIONS = {".pdf", ".docx", ".txt", ".png", ".jpg", ".jpeg"}

SECRET_KEYS = {
    "password",
    "passcode",
    "secret",
    "api_key",
    "apikey",
    "gemini_api_key",
    "supabase_service_role_key",
    "supabase_jwt_secret",
    "authorization",
    "access_token",
    "refresh_token",
    "jwt",
    "token",
    "card_number",
    "cvv",
    "cvc",
}


def mask_phone(phone: Optional[str]) -> str:
    raw = str(phone or "").strip()
    if not raw:
        return ""
    digits = re.sub(r"\D", "", raw)
    if len(digits) < 4:
        return "****"
    return f"***-***-{digits[-4:]}"


def mask_email(email: Optional[str]) -> str:
    raw = str(email or "").strip()
    if not raw or "@" not in raw:
        return ""
    local, domain = raw.split("@", 1)
    prefix = local[:2] if len(local) >= 2 else local[:1]
    return f"{prefix}***@{domain}"


def mask_dob(dob: Optional[str]) -> str:
    raw = str(dob or "").strip()
    if len(raw) >= 4:
        return f"{raw[:4]}-**-**"
    return "****-**-**"


def mask_member_id(member_id: Optional[str]) -> str:
    raw = str(member_id or "").strip()
    if not raw:
        return ""
    if len(raw) <= 4:
        return "****"
    return f"***{raw[-4:]}"


def sanitize_log_details(details: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Strip credentials, tokens, payment card numbers, and raw PHI before storing audit records."""
    if not isinstance(details, dict):
        return {}
    cleaned: Dict[str, Any] = {}
    for k, v in details.items():
        kl = str(k).lower()
        if any(sk in kl for sk in SECRET_KEYS):
            cleaned[k] = "[REDACTED]"
        elif kl in ("phone", "mobile", "emergency_contact") and isinstance(v, str):
            cleaned[k] = mask_phone(v)
        elif kl == "email" and isinstance(v, str):
            cleaned[k] = mask_email(v)
        elif kl in ("date_of_birth", "dob") and isinstance(v, str):
            cleaned[k] = mask_dob(v)
        elif isinstance(v, dict):
            cleaned[k] = sanitize_log_details(v)
        elif isinstance(v, str) and len(v) > 500:
            cleaned[k] = v[:500] + "..."
        else:
            cleaned[k] = v
    return cleaned


def apply_patient_privacy(patient: Dict[str, Any], actor_role: str) -> Dict[str, Any]:
    """
    Returns patient dict with masked contact fields for non-privileged directory views,
    while always exposing explicit masked_* fields cleanly.
    """
    out = dict(patient)
    out["masked_phone"] = mask_phone(patient.get("phone"))
    out["masked_email"] = mask_email(patient.get("email"))
    out["masked_dob"] = mask_dob(patient.get("date_of_birth"))
    out["masked_insurance_member_id"] = mask_member_id(patient.get("insurance_member_id"))

    # Full PHI contact details only for roles directly handling intake/billing/care coordination
    if actor_role in ("nurse", "doctor"):
        out["phone"] = out["masked_phone"]
        out["email"] = out["masked_email"]
        out["insurance_member_id"] = out["masked_insurance_member_id"]
        out["phi_masked"] = True
    else:
        out["phi_masked"] = False
    return out


def sanitize_filename(filename: str) -> str:
    """Prevent directory traversal, null-byte injection, and unsafe characters in filenames."""
    base = os.path.basename(str(filename or "").replace("\\", "/").replace("\x00", ""))
    base = re.sub(r"[^A-Za-z0-9._-]", "_", base).strip("._")
    return base or "document.bin"


def validate_uploaded_file_bytes(filename: str, content: bytes) -> Tuple[str, str]:
    """Validate extension, size (<= 5 MB), and binary magic signature for PDF, DOCX, TXT, PNG, JPG."""
    safe_name = sanitize_filename(filename)
    _, ext = os.path.splitext(safe_name.lower())
    if ext not in ALLOWED_DOC_EXTENSIONS:
        raise ValueError(f"File type '{ext or 'unknown'}' is not permitted. Allowed: {', '.join(sorted(ALLOWED_DOC_EXTENSIONS))}.")
    if not content:
        raise ValueError("Uploaded file is empty.")
    if len(content) > MAX_DOCUMENT_BYTES:
        raise ValueError(f"File exceeds maximum allowed size of {MAX_DOCUMENT_BYTES // (1024 * 1024)} MB.")

    if ext == ".pdf" and not content.startswith(b"%PDF-"):
        raise ValueError("Invalid PDF signature.")
    if ext == ".docx" and not content.startswith(b"PK"):
        raise ValueError("Invalid DOCX archive signature.")
    if ext == ".png" and not content.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Invalid PNG image signature.")
    if ext in (".jpg", ".jpeg") and not content.startswith(b"\xff\xd8\xff"):
        raise ValueError("Invalid JPEG image signature.")
    if ext == ".txt":
        try:
            content.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError("Text document must be valid UTF-8.") from exc

    mime_map = {
        ".pdf": "application/pdf",
        ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".txt": "text/plain; charset=utf-8",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
    }
    return safe_name, mime_map[ext]


class SlidingWindowRateLimiter:
    """Thread-safe per-client sliding-window rate limiter for sensitive API routes."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._hits: Dict[str, Deque[float]] = defaultdict(deque)

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()

    def check(self, key: str, max_requests: int, window_seconds: int) -> Tuple[bool, int, int]:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            dq = self._hits[key]
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= max_requests:
                retry_after = max(1, int(window_seconds - (now - dq[0])))
                return False, 0, retry_after
            dq.append(now)
            remaining = max(0, max_requests - len(dq))
            return True, remaining, 0


rate_limiter = SlidingWindowRateLimiter()


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """Attach standard HTTP security headers and API cache controls."""

    async def dispatch(self, request: Request, call_next) -> Response:
        response: Response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault(
            "Permissions-Policy",
            "camera=(), geolocation=(), microphone=(self)",
        )
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; frame-ancestors 'none'; object-src 'none'",
        )
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store, no-cache, must-revalidate")
            response.headers.setdefault("Pragma", "no-cache")
        return response


class RequestSizeLimitMiddleware(BaseHTTPMiddleware):
    """Reject oversized payloads (> 6 MB) before full body buffering."""

    async def dispatch(self, request: Request, call_next) -> Response:
        cl = request.headers.get("content-length")
        if cl:
            try:
                if int(cl) > MAX_REQUEST_BODY_BYTES:
                    return Response(
                        content='{"detail":"Request payload exceeds maximum 6 MB limit."}',
                        status_code=413,
                        media_type="application/json",
                    )
            except ValueError:
                return Response(
                    content='{"detail":"Invalid Content-Length header."}',
                    status_code=400,
                    media_type="application/json",
                )
        return await call_next(request)
