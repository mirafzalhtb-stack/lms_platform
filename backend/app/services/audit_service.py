from __future__ import annotations

import enum
import re
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.audit import AuditLog
from app.models.enums import UserRole
from app.models.user import User

MASK = "***"

SENSITIVE_KEY_MARKERS = (
    "password",
    "passwd",
    "pwd",
    "hash",
    "token",
    "secret",
    "mfa",
    "totp",
    "backup_code",
    "recovery_code",
    "receipt_file",
    "receipt_asset",
    "file_bytes",
    "cookie",
    "authorization",
    "api_key",
    "apikey",
    "private_key",
)

INLINE_SECRET_RE = re.compile(
    r"((?:password|passwd|secret|token|authorization)\s*[:=]\s*)(\S+)",
    re.IGNORECASE,
)

ROLE_LABELS_UZ: dict[str, str] = {
    UserRole.SUPER_ADMIN.value: "Super Admin",
    UserRole.ADMIN.value: "Admin",
    UserRole.TEACHER.value: "O'qituvchi",
    UserRole.STUDENT.value: "Talaba",
    "system": "Tizim",
}


def role_label_uz(role: UserRole | str | None) -> str:
    if role is None:
        return "Tizim"
    key = role.value if isinstance(role, enum.Enum) else str(role)
    return ROLE_LABELS_UZ.get(key, key)


def _is_sensitive_key(key: str) -> bool:
    lowered = key.lower()
    return any(marker in lowered for marker in SENSITIVE_KEY_MARKERS)


def _to_json_safe(val: Any) -> Any:
    if val is None or isinstance(val, (bool, int, float)):
        return val
    if isinstance(val, Decimal):
        return float(val) if val % 1 != 0 else int(val)
    if isinstance(val, uuid.UUID):
        return str(val)
    if isinstance(val, (datetime, date)):
        return val.isoformat()
    if isinstance(val, enum.Enum):
        return val.value
    if isinstance(val, str):
        return INLINE_SECRET_RE.sub(r"\1***", val)
    if isinstance(val, bytes):
        return MASK
    if isinstance(val, (list, tuple, set)):
        return [_to_json_safe(x) for x in val]
    if isinstance(val, dict):
        return sanitize_audit_changes(val)
    return str(val)


def sanitize_audit_changes(data: dict[str, Any] | None, *, _depth: int = 0) -> dict[str, Any]:
    """
    Recursively masks sensitive fields (passwords, hashes, tokens, MFA secrets,
    backup codes, receipt files, webhook secrets) as '***' and converts values to JSON-safe types.
    """
    if not data or _depth > 10:
        return {}
    cleaned: dict[str, Any] = {}
    for raw_k, raw_v in data.items():
        k = str(raw_k)
        if _is_sensitive_key(k):
            if isinstance(raw_v, dict) and ("old" in raw_v or "new" in raw_v):
                cleaned[k] = {
                    "old": MASK if raw_v.get("old") is not None else None,
                    "new": MASK if raw_v.get("new") is not None else None,
                }
            else:
                cleaned[k] = MASK
        elif isinstance(raw_v, dict):
            cleaned[k] = sanitize_audit_changes(raw_v, _depth=_depth + 1)
        elif isinstance(raw_v, (list, tuple)):
            cleaned[k] = [_to_json_safe(item) for item in raw_v]
        else:
            cleaned[k] = _to_json_safe(raw_v)
    return cleaned


def _extract_target(target: Any) -> tuple[str, str | None]:
    if target is None:
        return "system", None
    if isinstance(target, tuple) and len(target) == 2:
        t_type, t_id = target
        return str(t_type)[:64], (str(t_id)[:128] if t_id is not None else None)
    if isinstance(target, str):
        return target[:64], None
    t_type = type(target).__name__.lower()[:64]
    t_id = getattr(target, "id", None)
    return t_type, (str(t_id)[:128] if t_id is not None else None)


def _extract_request_meta(request: Request | None) -> tuple[str | None, str | None, str | None]:
    if request is None:
        return None, None, None
    forwarded = request.headers.get("X-Forwarded-For") or ""
    ip_address = forwarded.split(",")[0].strip()[:64] if forwarded else (
        request.client.host[:64] if request.client and request.client.host else None
    )
    user_agent = (request.headers.get("User-Agent") or "")[:300] or None
    request_id = (
        getattr(request.state, "request_id", None)
        or request.headers.get("X-Request-ID")
        or None
    )
    if request_id is not None:
        request_id = str(request_id)[:64]
    return ip_address, user_agent, request_id


async def audit(
    db: AsyncSession,
    actor: User | None,
    action: str,
    target: Any,
    summary: str,
    changes: dict[str, Any] | None = None,
    request: Request | None = None,
    *,
    actor_name: str | None = None,
    actor_role: str | None = None,
) -> AuditLog:
    """
    Stages an immutable AuditLog entry in the SAME SQLAlchemy transaction as the caller's change.
    Does NOT commit — the caller's commit persists both the domain change and the audit entry atomically.
    """
    target_type, target_id = _extract_target(target)
    ip_address, user_agent, request_id = _extract_request_meta(request)

    resolved_actor_id = actor.id if actor is not None else None
    resolved_actor_name = (
        actor_name
        if actor_name is not None
        else (actor.full_name if actor is not None else "Tizim")
    )[:160]
    resolved_actor_role = (
        actor_role
        if actor_role is not None
        else (actor.role.value if actor is not None else "system")
    )[:40]

    safe_summary = INLINE_SECRET_RE.sub(r"\1***", summary).strip()[:2000]
    safe_changes = sanitize_audit_changes(changes)

    entry = AuditLog(
        id=uuid.uuid4(),
        created_at=datetime.now(timezone.utc),
        actor_id=resolved_actor_id,
        actor_name=resolved_actor_name,
        actor_role=resolved_actor_role,
        action=action[:80],
        target_type=target_type,
        target_id=target_id,
        summary=safe_summary,
        changes=safe_changes,
        ip_address=ip_address,
        user_agent=user_agent,
        request_id=request_id,
    )
    db.add(entry)
    return entry
