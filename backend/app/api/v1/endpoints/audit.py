from __future__ import annotations

import csv
import io
import json
import math
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.permissions import require_roles
from app.models.audit import AuditLog
from app.models.enums import UserRole
from app.models.user import User
from app.services.audit_service import audit, role_label_uz

router = APIRouter(
    prefix="/audit-logs",
    tags=["Audit Logs (Super Admin Only)"],
    dependencies=[Depends(require_roles(UserRole.SUPER_ADMIN))],
)

MAX_EXPORT_ROWS = 50_000


def _apply_audit_filters(
    stmt,
    *,
    date_from: datetime | None,
    date_to: datetime | None,
    actor_id: uuid.UUID | None,
    actor_search: str | None,
    action: str | None,
    target_type: str | None,
    search: str | None,
):
    if date_from is not None:
        stmt = stmt.where(AuditLog.created_at >= date_from)
    if date_to is not None:
        stmt = stmt.where(AuditLog.created_at <= date_to)
    if actor_id is not None:
        stmt = stmt.where(AuditLog.actor_id == actor_id)
    if actor_search and actor_search.strip():
        stmt = stmt.where(AuditLog.actor_name.ilike(f"%{actor_search.strip()}%"))
    if action and action.strip():
        clean = action.strip()
        if "." in clean:
            stmt = stmt.where(AuditLog.action == clean)
        else:
            stmt = stmt.where(AuditLog.action.ilike(f"{clean}%"))
    if target_type and target_type.strip():
        stmt = stmt.where(AuditLog.target_type == target_type.strip())
    if search and search.strip():
        stmt = stmt.where(AuditLog.summary.ilike(f"%{search.strip()}%"))
    return stmt


def _safe_csv_cell(value: object) -> str:
    text = "" if value is None else str(value)
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + text
    return text


def _serialize_audit(row: AuditLog) -> dict:
    return {
        "id": row.id,
        "created_at": row.created_at,
        "actor_id": row.actor_id,
        "actor_name": row.actor_name,
        "actor_role": row.actor_role,
        "action": row.action,
        "target_type": row.target_type,
        "target_id": row.target_id,
        "summary": row.summary,
        "changes": row.changes or {},
        "ip_address": row.ip_address,
        "user_agent": row.user_agent,
        "request_id": row.request_id,
    }


@router.get("")
async def list_audit_logs(
    date_from: datetime | None = Query(default=None),
    date_to: datetime | None = Query(default=None),
    actor_id: uuid.UUID | None = Query(default=None),
    actor_search: str | None = Query(default=None),
    action: str | None = Query(default=None),
    target_type: str | None = Query(default=None),
    search: str | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    _: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    count_stmt = _apply_audit_filters(
        select(func.count(AuditLog.id)),
        date_from=date_from,
        date_to=date_to,
        actor_id=actor_id,
        actor_search=actor_search,
        action=action,
        target_type=target_type,
        search=search,
    )
    total = int((await db.scalar(count_stmt)) or 0)

    data_stmt = _apply_audit_filters(
        select(AuditLog),
        date_from=date_from,
        date_to=date_to,
        actor_id=actor_id,
        actor_search=actor_search,
        action=action,
        target_type=target_type,
        search=search,
    ).order_by(AuditLog.created_at.desc()).offset((page - 1) * page_size).limit(page_size)

    rows = (await db.scalars(data_stmt)).all()
    total_pages = max(1, math.ceil(total / page_size)) if total > 0 else 1
    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": total_pages,
        "items": [_serialize_audit(r) for r in rows],
    }


@router.get("/export")
async def export_audit_logs_csv(
    request: Request,
    date_from: datetime | None = Query(default=None),
    date_to: datetime | None = Query(default=None),
    actor_id: uuid.UUID | None = Query(default=None),
    actor_search: str | None = Query(default=None),
    action: str | None = Query(default=None),
    target_type: str | None = Query(default=None),
    search: str | None = Query(default=None),
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    stmt = _apply_audit_filters(
        select(AuditLog),
        date_from=date_from,
        date_to=date_to,
        actor_id=actor_id,
        actor_search=actor_search,
        action=action,
        target_type=target_type,
        search=search,
    ).order_by(AuditLog.created_at.desc()).limit(MAX_EXPORT_ROWS)

    rows = (await db.scalars(stmt)).all()

    # Audit the export itself
    await audit(
        db,
        actor,
        "audit.export",
        ("audit_logs", None),
        f"{role_label_uz(actor.role)} {actor.full_name} audit jurnalini CSV formatida eksport qildi ({len(rows)} ta yozuv)",
        changes={
            "exported_rows": {"old": None, "new": len(rows)},
            "filters": {
                "old": None,
                "new": {
                    "date_from": date_from,
                    "date_to": date_to,
                    "actor_id": actor_id,
                    "actor_search": actor_search,
                    "action": action,
                    "target_type": target_type,
                    "search": search,
                },
            },
        },
        request=request,
    )
    await db.commit()

    buf = io.StringIO()
    buf.write("\ufeff")  # UTF-8 BOM for Excel compatibility
    writer = csv.writer(buf)
    writer.writerow([
        "id",
        "created_at",
        "actor_id",
        "actor_name",
        "actor_role",
        "action",
        "target_type",
        "target_id",
        "summary",
        "changes",
        "ip_address",
        "user_agent",
        "request_id",
    ])
    for r in rows:
        writer.writerow([
            _safe_csv_cell(r.id),
            _safe_csv_cell(r.created_at.isoformat() if r.created_at else ""),
            _safe_csv_cell(r.actor_id),
            _safe_csv_cell(r.actor_name),
            _safe_csv_cell(r.actor_role),
            _safe_csv_cell(r.action),
            _safe_csv_cell(r.target_type),
            _safe_csv_cell(r.target_id),
            _safe_csv_cell(r.summary),
            _safe_csv_cell(json.dumps(r.changes or {}, ensure_ascii=False)),
            _safe_csv_cell(r.ip_address),
            _safe_csv_cell(r.user_agent),
            _safe_csv_cell(r.request_id),
        ])

    stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    return Response(
        content=buf.getvalue().encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="audit_logs_{stamp}.csv"',
            "Cache-Control": "no-store",
        },
    )
