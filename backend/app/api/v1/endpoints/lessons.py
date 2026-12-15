from __future__ import annotations

import uuid
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.permissions import ensure_group_access, get_current_user, require_roles
from app.models.course import CourseModule, GroupLessonCustomization
from app.models.enums import EnrollmentStatus, UserRole
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.lesson import Lesson
from app.models.user import User
from app.services.feature_service import resolve_group_features
from app.services.payment_service import evaluate_student_group_access

router = APIRouter(tags=["Groups & Lessons"])


class CreateLessonRequest(BaseModel):
    title: str = Field(min_length=1, max_length=220)
    description: str | None = None
    order_index: int = 0
    is_published: bool = True


class UpdateLessonRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=220)
    description: str | None = None
    is_published: bool | None = None


class ReorderLessonsRequest(BaseModel):
    lesson_ids: list[uuid.UUID]


class CustomizeSharedLessonRequest(BaseModel):
    is_hidden: bool = False
    custom_title: str | None = Field(default=None, max_length=220)
    custom_notes: str | None = None


@router.get("/groups")
async def list_my_groups(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    base_opts = selectinload(StudyGroup.course_module).selectinload(CourseModule.course)
    if current_user.role in {UserRole.SUPER_ADMIN, UserRole.ADMIN}:
        stmt = select(StudyGroup).options(base_opts).order_by(StudyGroup.created_at.desc())
    elif current_user.role == UserRole.TEACHER:
        stmt = (
            select(StudyGroup)
            .options(base_opts)
            .join(GroupTeacher, GroupTeacher.group_id == StudyGroup.id)
            .where(GroupTeacher.teacher_id == current_user.id)
        )
    else:
        stmt = (
            select(StudyGroup)
            .options(base_opts)
            .join(GroupEnrollment, GroupEnrollment.group_id == StudyGroup.id)
            .where(
                GroupEnrollment.student_id == current_user.id,
                GroupEnrollment.status == EnrollmentStatus.ACTIVE,
            )
        )
    groups = (await db.scalars(stmt)).all()

    results = []
    for g in groups:
        teacher_id = current_user.id if current_user.role == UserRole.TEACHER else None
        feats = await resolve_group_features(db, g.id, acting_teacher_id=teacher_id)
        payment_access = (
            (await evaluate_student_group_access(db, current_user.id, g.id)).__dict__
            if current_user.role == UserRole.STUDENT
            else None
        )
        results.append({
            "id": g.id,
            "name": g.name,
            "code": g.code,
            "subject": g.subject,
            "description": g.description,
            "course_module_id": g.course_module_id,
            "course_title": g.course_module.course.title if g.course_module and g.course_module.course else None,
            "module_title": g.course_module.title if g.course_module else None,
            "effective_features": feats.__dict__,
            "payment_access": payment_access,
        })
    return results


@router.get("/groups/{group_id}/lessons")
async def list_group_lessons(
    group_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await ensure_group_access(db, current_user, group_id)
    group = await db.get(StudyGroup, group_id)
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")

    output: list[dict] = []

    # 1. Shared Course Module Lessons (with per-group teacher customizations + extra group materials)
    if group.course_module_id:
        shared_stmt = (
            select(Lesson)
            .options(selectinload(Lesson.materials))
            .where(Lesson.course_module_id == group.course_module_id)
            .order_by(Lesson.order_index.asc(), Lesson.created_at.asc())
        )
        shared_lessons = (await db.scalars(shared_stmt)).all()

        custom_rows = (
            await db.scalars(
                select(GroupLessonCustomization).where(GroupLessonCustomization.group_id == group_id)
            )
        ).all()
        custom_map = {c.shared_lesson_id: c for c in custom_rows}

        for l in shared_lessons:
            custom = custom_map.get(l.id)
            is_hidden = custom.is_hidden if custom else False
            if current_user.role == UserRole.STUDENT and (is_hidden or not l.is_published):
                continue

            visible_materials = [
                {
                    "id": m.id,
                    "title": m.title,
                    "description": m.description,
                    "material_type": m.material_type,
                    "youtube_video_id": m.youtube_video_id,
                    "duration_seconds": m.duration_seconds,
                    "is_downloadable": m.is_downloadable,
                    "is_group_addition": m.override_group_id is not None,
                }
                for m in l.materials
                if m.override_group_id is None or m.override_group_id == group_id
            ]
            output.append({
                "id": l.id,
                "source": "shared",
                "title": (custom.custom_title if custom and custom.custom_title else l.title),
                "original_title": l.title,
                "description": l.description,
                "custom_notes": custom.custom_notes if custom else None,
                "is_hidden": is_hidden,
                "order_index": l.order_index,
                "is_published": l.is_published,
                "materials": visible_materials,
            })

    # 2. Custom Group-Only Lessons
    custom_stmt = (
        select(Lesson)
        .options(selectinload(Lesson.materials))
        .where(Lesson.group_id == group_id)
        .order_by(Lesson.order_index.asc(), Lesson.created_at.asc())
    )
    if current_user.role == UserRole.STUDENT:
        custom_stmt = custom_stmt.where(Lesson.is_published.is_(True))

    group_lessons = (await db.scalars(custom_stmt)).all()
    for l in group_lessons:
        output.append({
            "id": l.id,
            "source": "custom",
            "title": l.title,
            "original_title": l.title,
            "description": l.description,
            "custom_notes": None,
            "is_hidden": False,
            "order_index": l.order_index,
            "is_published": l.is_published,
            "materials": [
                {
                    "id": m.id,
                    "title": m.title,
                    "description": m.description,
                    "material_type": m.material_type,
                    "youtube_video_id": m.youtube_video_id,
                    "duration_seconds": m.duration_seconds,
                    "is_downloadable": m.is_downloadable,
                    "is_group_addition": True,
                }
                for m in l.materials
            ],
        })

    return output


@router.put("/groups/{group_id}/shared-lessons/{shared_lesson_id}/customize")
async def customize_shared_lesson_for_group(
    group_id: uuid.UUID,
    shared_lesson_id: uuid.UUID,
    body: CustomizeSharedLessonRequest,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    await ensure_group_access(db, current_user, group_id, require_teach_access=True)
    shared_lesson = await db.get(Lesson, shared_lesson_id)
    if not shared_lesson or shared_lesson.course_module_id is None:
        raise HTTPException(status_code=404, detail="Shared course lesson not found")

    custom = await db.scalar(
        select(GroupLessonCustomization).where(
            GroupLessonCustomization.group_id == group_id,
            GroupLessonCustomization.shared_lesson_id == shared_lesson_id,
        )
    )
    if not custom:
        custom = GroupLessonCustomization(
            group_id=group_id,
            shared_lesson_id=shared_lesson_id,
        )
        db.add(custom)

    custom.is_hidden = body.is_hidden
    custom.custom_title = body.custom_title.strip() if body.custom_title else None
    custom.custom_notes = body.custom_notes.strip() if body.custom_notes else None
    custom.updated_by_id = current_user.id
    await db.commit()
    return {
        "group_id": group_id,
        "shared_lesson_id": shared_lesson_id,
        "is_hidden": custom.is_hidden,
        "custom_title": custom.custom_title,
        "custom_notes": custom.custom_notes,
    }


@router.post("/groups/{group_id}/lessons", status_code=status.HTTP_201_CREATED)
async def create_lesson(
    group_id: uuid.UUID,
    body: CreateLessonRequest,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    await ensure_group_access(db, current_user, group_id, require_teach_access=True)
    lesson = Lesson(group_id=group_id, course_module_id=None, created_by_id=current_user.id, **body.model_dump())
    db.add(lesson)
    await db.commit()
    return {"id": lesson.id, "title": lesson.title, "order_index": lesson.order_index}


@router.patch("/lessons/{lesson_id}")
async def update_lesson(
    lesson_id: uuid.UUID,
    body: UpdateLessonRequest,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    lesson = await db.get(Lesson, lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="Lesson not found")
    if lesson.group_id is not None:
        await ensure_group_access(db, current_user, lesson.group_id, require_teach_access=True)
    elif current_user.role != UserRole.SUPER_ADMIN:
        raise HTTPException(status_code=403, detail="Only Super Admin can rename master shared lessons")

    for field, value in body.model_dump(exclude_unset=True).items():
        setattr(lesson, field, value)
    await db.commit()
    return {"id": lesson.id, "title": lesson.title, "is_published": lesson.is_published}


@router.delete("/lessons/{lesson_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_lesson(
    lesson_id: uuid.UUID,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    lesson = await db.get(Lesson, lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="Lesson not found")
    if lesson.group_id is not None:
        await ensure_group_access(db, current_user, lesson.group_id, require_teach_access=True)
    elif current_user.role != UserRole.SUPER_ADMIN:
        raise HTTPException(status_code=403, detail="Only Super Admin can delete master shared lessons")

    await db.delete(lesson)
    await db.commit()


@router.patch("/groups/{group_id}/lessons/reorder")
async def reorder_lessons(
    group_id: uuid.UUID,
    body: ReorderLessonsRequest,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    await ensure_group_access(db, current_user, group_id, require_teach_access=True)
    lessons = (await db.scalars(select(Lesson).where(Lesson.group_id == group_id))).all()
    lesson_map = {l.id: l for l in lessons}
    for idx, lid in enumerate(body.lesson_ids):
        if lid in lesson_map:
            lesson_map[lid].order_index = idx
    await db.commit()
    return {"reordered": len(body.lesson_ids)}
