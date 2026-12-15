from __future__ import annotations

import uuid
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from app.core.config import get_settings
from app.core.database import get_db
from app.core.permissions import ensure_lesson_access, get_current_user
from app.core.security import create_presentation_token, decode_token
from app.core.storage import get_storage_provider
from app.models.enums import MaterialType
from app.models.lesson import LessonMaterial
from app.models.user import User

router = APIRouter(prefix="/presentations", tags=["HTML Presentations"])
settings = get_settings()


class PresentationLaunchResponse(BaseModel):
    material_id: uuid.UUID
    title: str
    render_url: str
    expires_in_seconds: int
    recommended_sandbox_attr: str = "allow-scripts allow-forms"


def _build_presentation_csp() -> str:
    extra = " ".join(settings.FRONTEND_ORIGINS)
    frame_ancestors = f"'self' {extra}".strip()
    ext_src = " https:" if settings.HTML_PRESENTATION_ALLOW_HTTPS_ASSETS else ""
    return "; ".join([
        "sandbox allow-scripts allow-forms",
        "default-src 'none'",
        f"script-src 'unsafe-inline' 'unsafe-eval' blob: data:{ext_src}",
        f"style-src 'unsafe-inline' data:{ext_src}",
        f"img-src data: blob:{ext_src}",
        f"font-src data:{ext_src}",
        "media-src data: blob:",
        "connect-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        f"frame-ancestors {frame_ancestors}",
    ])


@router.post("/{material_id}/launch", response_model=PresentationLaunchResponse)
async def launch_html_presentation(
    material_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> PresentationLaunchResponse:
    stmt = (
        select(LessonMaterial)
        .options(joinedload(LessonMaterial.lesson))
        .where(LessonMaterial.id == material_id)
    )
    material = await db.scalar(stmt)
    if not material or material.material_type != MaterialType.HTML_PRESENTATION:
        raise HTTPException(status_code=404, detail="HTML presentation not found")

    await ensure_lesson_access(db, current_user, material.lesson, override_group_id=material.override_group_id)

    token = create_presentation_token(current_user.id, material.id)
    render_url = f"{settings.API_V1_PREFIX}/presentations/{material.id}/render?token={token}"
    return PresentationLaunchResponse(
        material_id=material.id,
        title=material.title,
        render_url=render_url,
        expires_in_seconds=settings.PRESENTATION_TOKEN_EXPIRE_MINUTES * 60,
    )


@router.get("/{material_id}/render")
async def render_html_presentation(
    material_id: uuid.UUID,
    token: str = Query(..., min_length=20),
    db: AsyncSession = Depends(get_db),
) -> Response:
    try:
        payload = decode_token(token, expected_type="presentation")
    except ValueError:
        raise HTTPException(status_code=401, detail="Invalid or expired presentation token")

    if payload.get("material_id") != str(material_id):
        raise HTTPException(status_code=403, detail="Token does not match requested presentation")

    stmt = (
        select(LessonMaterial)
        .options(joinedload(LessonMaterial.media_asset))
        .where(LessonMaterial.id == material_id)
    )
    material = await db.scalar(stmt)
    if not material or material.material_type != MaterialType.HTML_PRESENTATION or not material.media_asset:
        raise HTTPException(status_code=404, detail="HTML presentation asset not found")

    storage = get_storage_provider()
    html_bytes = await storage.read(material.media_asset.storage_key)

    return Response(
        content=html_bytes,
        media_type="text/html; charset=utf-8",
        headers={
            "Content-Security-Policy": _build_presentation_csp(),
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Cache-Control": "private, no-store",
            "Cross-Origin-Resource-Policy": "cross-origin",
        },
    )
