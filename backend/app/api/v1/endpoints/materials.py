from __future__ import annotations

import re
import uuid
from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, UploadFile, status
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from app.core.config import get_settings
from app.core.database import get_db
from app.core.permissions import (
    bearer_scheme,
    ensure_group_access,
    ensure_group_feature_enabled,
    ensure_lesson_access,
    get_current_user,
    require_roles,
)
from app.core.sanitize import safe_download_filename, sanitize_text
from app.core.security import create_media_token, decode_token
from app.core.storage import (
    get_storage_provider,
    inspect_upload_metadata,
    stream_and_save_upload,
)
from app.models.enums import MaterialType, UserRole
from app.models.lesson import Lesson, LessonMaterial, MediaAsset, VideoReminderQuestion
from app.models.user import User
from app.services.audit_service import audit, role_label_uz

router = APIRouter(tags=["Materials & Video Notes"])
settings = get_settings()

YOUTUBE_ID_RE = re.compile(
    r"(?:youtube\.com/(?:watch\?v=|embed/|shorts/)|youtu\.be/)([A-Za-z0-9_-]{11})"
)


class YouTubeMaterialCreate(BaseModel):
    title: str = Field(min_length=1, max_length=220)
    youtube_url: str
    description: str | None = None
    duration_seconds: int | None = None
    override_group_id: uuid.UUID | None = None


class VideoQuestionCreate(BaseModel):
    question_text: str = Field(min_length=1, max_length=1000)
    timestamp_seconds: int | None = Field(default=None, ge=0)


class VideoQuestionUpdate(BaseModel):
    question_text: str | None = Field(default=None, min_length=1, max_length=1000)
    is_resolved: bool | None = None


@router.post("/lessons/{lesson_id}/materials/upload", status_code=status.HTTP_201_CREATED)
async def upload_lesson_material(
    lesson_id: uuid.UUID,
    title: str = Form(...),
    description: str | None = Form(default=None),
    override_group_id: uuid.UUID | None = Form(default=None),
    file: UploadFile = File(...),
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    lesson = await db.get(Lesson, lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="Lesson not found")

    await ensure_lesson_access(
        db,
        current_user,
        lesson,
        require_teach_access=True,
        override_group_id=override_group_id,
    )
    material_type, _, _, _ = inspect_upload_metadata(file)
    effective_group_id = lesson.group_id or override_group_id
    if material_type == MaterialType.SERVER_VIDEO and effective_group_id is not None:
        await ensure_group_feature_enabled(db, current_user, effective_group_id, "server_video_upload_enabled")

    storage = get_storage_provider()
    scope_prefix = (
        f"groups/{effective_group_id}/lessons/{lesson.id}"
        if effective_group_id
        else f"modules/{lesson.course_module_id}/lessons/{lesson.id}"
    )
    stored = await stream_and_save_upload(file, storage, scope_prefix)

    asset = MediaAsset(
        uploaded_by_id=current_user.id,
        storage_backend=storage.backend,
        storage_key=stored.storage_key,
        original_filename=file.filename or f"file{stored.extension}",
        mime_type=stored.mime_type,
        file_extension=stored.extension,
        size_bytes=stored.size_bytes,
        sha256_checksum=stored.sha256_checksum,
    )
    db.add(asset)
    await db.flush()

    material = LessonMaterial(
        lesson_id=lesson.id,
        override_group_id=override_group_id if lesson.course_module_id else None,
        title=title,
        description=description,
        material_type=stored.material_type,
        media_asset_id=asset.id,
        is_downloadable=(stored.material_type != MaterialType.HTML_PRESENTATION),
    )
    db.add(material)
    await db.commit()
    return {"id": material.id, "material_type": material.material_type, "asset_id": asset.id}


@router.post("/lessons/{lesson_id}/materials/youtube", status_code=status.HTTP_201_CREATED)
async def add_youtube_material(
    lesson_id: uuid.UUID,
    body: YouTubeMaterialCreate,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    lesson = await db.get(Lesson, lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="Lesson not found")
    await ensure_lesson_access(
        db,
        current_user,
        lesson,
        require_teach_access=True,
        override_group_id=body.override_group_id,
    )

    match = YOUTUBE_ID_RE.search(body.youtube_url)
    if not match:
        raise HTTPException(status_code=400, detail="Invalid YouTube URL")

    material = LessonMaterial(
        lesson_id=lesson.id,
        override_group_id=body.override_group_id if lesson.course_module_id else None,
        title=body.title,
        description=body.description,
        material_type=MaterialType.YOUTUBE_VIDEO,
        youtube_url=body.youtube_url,
        youtube_video_id=match.group(1),
        duration_seconds=body.duration_seconds,
        is_downloadable=False,
    )
    db.add(material)
    await db.commit()
    return {"id": material.id, "youtube_video_id": material.youtube_video_id}


@router.delete("/materials/{material_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_lesson_material(
    material_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(LessonMaterial)
        .options(joinedload(LessonMaterial.lesson), joinedload(LessonMaterial.media_asset))
        .where(LessonMaterial.id == material_id)
    )
    material = await db.scalar(stmt)
    if not material:
        raise HTTPException(status_code=404, detail="Material not found")
    await ensure_lesson_access(
        db,
        current_user,
        material.lesson,
        require_teach_access=True,
        override_group_id=material.override_group_id,
    )

    mat_title = material.title
    mat_type = material.material_type.value if material.material_type else None
    lesson_id = material.lesson_id
    asset = material.media_asset
    await db.delete(material)
    await db.flush()

    if asset:
        storage = get_storage_provider()
        await storage.delete(asset.storage_key)
        await db.delete(asset)

    await audit(
        db,
        current_user,
        "material.delete",
        ("lesson_material", material_id),
        f"{role_label_uz(current_user.role)} {current_user.full_name} '{mat_title}' materialini o'chirdi",
        changes={
            "title": {"old": mat_title, "new": None},
            "material_type": {"old": mat_type, "new": None},
            "lesson_id": {"old": lesson_id, "new": None},
        },
        request=request,
    )
    await db.commit()


@router.post("/materials/{material_id}/access-url")
async def create_material_access_url(
    material_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Mints a short-lived single-material URL usable by <video>, <img>, <iframe pdf>, and downloads."""
    stmt = (
        select(LessonMaterial)
        .options(joinedload(LessonMaterial.lesson), joinedload(LessonMaterial.media_asset))
        .where(LessonMaterial.id == material_id)
    )
    material = await db.scalar(stmt)
    if not material or not material.media_asset:
        raise HTTPException(status_code=404, detail="Material asset not found")
    if material.material_type == MaterialType.HTML_PRESENTATION:
        raise HTTPException(status_code=400, detail="Use /presentations/{id}/launch for HTML presentations")

    if current_user.must_change_password:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "PASSWORD_CHANGE_REQUIRED",
                "message": "Davom etish uchun avval boshlang'ich parolingizni o'zgartiring.",
            },
        )
    await ensure_lesson_access(db, current_user, material.lesson, override_group_id=material.override_group_id)
    token = create_media_token(current_user.id, material.id)
    return {
        "material_id": material.id,
        "url": f"{settings.API_V1_PREFIX}/materials/{material.id}/content?token={token}",
        "expires_in_seconds": settings.PRESENTATION_TOKEN_EXPIRE_MINUTES * 60,
        "filename": material.media_asset.original_filename,
        "mime_type": material.media_asset.mime_type,
    }


@router.get("/materials/{material_id}/content")
async def get_material_file_content(
    material_id: uuid.UUID,
    token: str | None = Query(default=None),
    range_header: str | None = Header(default=None, alias="Range"),
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(LessonMaterial)
        .options(joinedload(LessonMaterial.lesson), joinedload(LessonMaterial.media_asset))
        .where(LessonMaterial.id == material_id)
    )
    material = await db.scalar(stmt)
    if not material or not material.media_asset:
        raise HTTPException(status_code=404, detail="Material asset not found")
    if material.material_type == MaterialType.HTML_PRESENTATION:
        raise HTTPException(status_code=400, detail="Use /presentations/{id}/launch for HTML presentations")

    if token:
        try:
            payload = decode_token(token, expected_type="media")
        except ValueError:
            raise HTTPException(status_code=401, detail="Invalid or expired media token")
        if payload.get("material_id") != str(material_id):
            raise HTTPException(status_code=403, detail="Media token does not match material")
    elif credentials:
        try:
            payload = decode_token(credentials.credentials, expected_type="access")
            user = await db.get(User, uuid.UUID(payload["sub"]))
        except (ValueError, KeyError):
            raise HTTPException(status_code=401, detail="Invalid bearer token")
        if not user or not user.is_active:
            raise HTTPException(status_code=401, detail="Account inactive")
        if user.must_change_password:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail={
                    "code": "PASSWORD_CHANGE_REQUIRED",
                    "message": "Davom etish uchun avval boshlang'ich parolingizni o'zgartiring.",
                },
            )
        if user.role in {UserRole.SUPER_ADMIN, UserRole.ADMIN} and not bool(user.mfa_enabled):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail={
                    "code": "MFA_SETUP_REQUIRED",
                    "message": "Administratorlar uchun ikki bosqichli tasdiqlash (MFA) yoqilishi shart.",
                },
            )
        await ensure_lesson_access(db, user, material.lesson, override_group_id=material.override_group_id)
    else:
        raise HTTPException(status_code=401, detail="Missing authentication token")

    storage = get_storage_provider()
    base_headers = {
        "Content-Disposition": f'inline; filename="{safe_download_filename(material.media_asset.original_filename)}"',
        "Content-Security-Policy": "default-src 'none'; media-src 'self'; img-src 'self'; sandbox",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=300",
    }
    return storage.build_download_response(
        material.media_asset.storage_key,
        media_type=material.media_asset.mime_type,
        headers=base_headers,
        range_header=range_header,
    )


@router.post("/materials/{material_id}/video-questions", status_code=status.HTTP_201_CREATED)
async def create_video_reminder_question(
    material_id: uuid.UUID,
    body: VideoQuestionCreate,
    current_user: User = Depends(require_roles(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    material = await db.get(LessonMaterial, material_id)
    if not material or material.material_type not in {
        MaterialType.YOUTUBE_VIDEO,
        MaterialType.SERVER_VIDEO,
    }:
        raise HTTPException(status_code=404, detail="Video material not found")

    lesson = await db.get(Lesson, material.lesson_id)
    await ensure_lesson_access(db, current_user, lesson, override_group_id=material.override_group_id)

    question = VideoReminderQuestion(
        student_id=current_user.id,
        material_id=material.id,
        question_text=sanitize_text(body.question_text, max_length=1000) or "",
        timestamp_seconds=body.timestamp_seconds,
    )
    db.add(question)
    await db.commit()
    return {
        "id": question.id,
        "timestamp_seconds": question.timestamp_seconds,
        "question_text": question.question_text,
        "is_resolved": question.is_resolved,
    }


@router.get("/materials/{material_id}/video-questions")
async def list_my_video_questions(
    material_id: uuid.UUID,
    current_user: User = Depends(require_roles(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(VideoReminderQuestion)
        .where(
            VideoReminderQuestion.material_id == material_id,
            VideoReminderQuestion.student_id == current_user.id,
        )
        .order_by(VideoReminderQuestion.timestamp_seconds.asc().nullslast())
    )
    rows = (await db.scalars(stmt)).all()
    return [
        {
            "id": q.id,
            "timestamp_seconds": q.timestamp_seconds,
            "question_text": q.question_text,
            "is_resolved": q.is_resolved,
        }
        for q in rows
    ]


@router.get("/student/video-questions")
async def list_all_student_video_questions(
    current_user: User = Depends(require_roles(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    """Cross-lesson overview of all saved video reminder questions for the logged-in student."""
    from app.models.enums import EnrollmentStatus
    from app.models.group import GroupEnrollment, StudyGroup

    stmt = (
        select(VideoReminderQuestion)
        .options(joinedload(VideoReminderQuestion.material).joinedload(LessonMaterial.lesson))
        .where(VideoReminderQuestion.student_id == current_user.id)
        .order_by(VideoReminderQuestion.is_resolved.asc(), VideoReminderQuestion.created_at.desc())
    )
    rows = (await db.scalars(stmt)).all()

    enrolled_groups = (
        await db.scalars(
            select(StudyGroup)
            .join(GroupEnrollment, GroupEnrollment.group_id == StudyGroup.id)
            .where(
                GroupEnrollment.student_id == current_user.id,
                GroupEnrollment.status == EnrollmentStatus.ACTIVE,
            )
        )
    ).all()
    group_by_module = {g.course_module_id: g.id for g in enrolled_groups if g.course_module_id}

    return [
        {
            "id": q.id,
            "material_id": q.material_id,
            "material_title": q.material.title,
            "lesson_title": q.material.lesson.title,
            "group_id": (
                q.material.lesson.group_id
                or q.material.override_group_id
                or group_by_module.get(q.material.lesson.course_module_id)
            ),
            "timestamp_seconds": q.timestamp_seconds,
            "question_text": q.question_text,
            "is_resolved": q.is_resolved,
        }
        for q in rows
    ]


@router.patch("/video-questions/{question_id}")
async def update_video_question(
    question_id: uuid.UUID,
    body: VideoQuestionUpdate,
    current_user: User = Depends(require_roles(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    question = await db.get(VideoReminderQuestion, question_id)
    if not question or question.student_id != current_user.id:
        raise HTTPException(status_code=404, detail="Video question not found")
    if body.question_text is not None:
        question.question_text = body.question_text
    if body.is_resolved is not None:
        question.is_resolved = body.is_resolved
    await db.commit()
    return {"id": question.id, "is_resolved": question.is_resolved}


@router.delete("/video-questions/{question_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_video_question(
    question_id: uuid.UUID,
    current_user: User = Depends(require_roles(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    question = await db.get(VideoReminderQuestion, question_id)
    if not question or question.student_id != current_user.id:
        raise HTTPException(status_code=404, detail="Video question not found")
    await db.delete(question)
    await db.commit()
