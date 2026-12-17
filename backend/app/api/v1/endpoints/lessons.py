from __future__ import annotations

import uuid
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.permissions import ensure_group_access, get_current_user, require_roles
from app.models.course import Course, CourseModule, GroupLessonCustomization, GroupLessonProgress
from app.models.enums import EnrollmentStatus, UserRole
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.lesson import Lesson
from app.models.user import User
from app.services.audit_service import audit, role_label_uz
from app.services.feature_service import resolve_group_features
from app.services.lesson_access_service import (
    classify_module_level,
    compute_lesson_unlock_state,
)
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


class UpdateGroupLevelRequest(BaseModel):
    course_module_id: uuid.UUID | None = None


class UpdateLessonProgressRequest(BaseModel):
    is_completed: bool | None = None
    is_unlocked: bool | None = None


class UnlockUpToRequest(BaseModel):
    lesson_id: uuid.UUID
    mark_completed: bool = False


@router.get("/groups")
async def list_my_groups(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    base_opts = (
        selectinload(StudyGroup.course_module)
        .selectinload(CourseModule.course)
        .selectinload(Course.modules)
    )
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
        course_modules = (
            [
                {
                    "id": m.id,
                    "title": m.title,
                    "level_code": m.level_code,
                    "order_index": m.order_index,
                }
                for m in sorted(g.course_module.course.modules, key=lambda x: x.order_index)
            ]
            if g.course_module and g.course_module.course
            else []
        )
        results.append({
            "id": g.id,
            "name": g.name,
            "code": g.code,
            "subject": g.subject,
            "description": g.description,
            "course_id": g.course_module.course_id if g.course_module else None,
            "course_module_id": g.course_module_id,
            "course_title": g.course_module.course.title if g.course_module and g.course_module.course else None,
            "module_title": g.course_module.title if g.course_module else None,
            "module_level_code": g.course_module.level_code if g.course_module else None,
            "module_order_index": g.course_module.order_index if g.course_module else None,
            "course_modules": course_modules,
            "effective_features": feats.__dict__,
            "payment_access": payment_access,
        })
    return results


@router.get("/groups/{group_id}/available-levels")
async def list_available_levels_for_group(
    group_id: uuid.UUID,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.ADMIN, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    """Returns courses and ordered module titles/IDs so teachers/admins can assign or upgrade a group's level."""
    await ensure_group_access(db, current_user, group_id, require_teach_access=True)
    stmt = (
        select(Course)
        .options(selectinload(Course.modules))
        .where(Course.is_active.is_(True))
        .order_by(Course.title.asc())
    )
    courses = (await db.scalars(stmt)).all()
    return [
        {
            "course_id": c.id,
            "course_title": c.title,
            "course_code": c.code,
            "modules": [
                {
                    "id": m.id,
                    "title": m.title,
                    "level_code": m.level_code,
                    "order_index": m.order_index,
                }
                for m in sorted(c.modules, key=lambda x: x.order_index)
            ],
        }
        for c in courses
    ]


@router.patch("/groups/{group_id}/level")
async def update_group_level(
    group_id: uuid.UUID,
    body: UpdateGroupLevelRequest,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.ADMIN, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    """Allows the group's assigned teacher (or admin/super admin) to set or upgrade the group's course level."""
    await ensure_group_access(db, current_user, group_id, require_teach_access=True)
    group = await db.get(StudyGroup, group_id)
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")

    mod: CourseModule | None = None
    if body.course_module_id is not None:
        mod = await db.get(CourseModule, body.course_module_id)
        if not mod:
            raise HTTPException(status_code=404, detail="Course level/module not found")

    group.course_module_id = body.course_module_id
    await db.commit()
    return {
        "group_id": group.id,
        "course_module_id": group.course_module_id,
        "module_title": mod.title if mod else None,
        "module_level_code": mod.level_code if mod else None,
        "module_order_index": mod.order_index if mod else None,
    }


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

    is_student = current_user.role == UserRole.STUDENT
    progress_rows = (
        await db.scalars(
            select(GroupLessonProgress).where(GroupLessonProgress.group_id == group_id)
        )
    ).all()
    progress_map = {p.lesson_id: p for p in progress_rows}

    output: list[dict] = []

    # 1. Course Level Modules & Shared Lessons (previous levels + current level + locked future levels)
    if group.course_module_id:
        current_mod = await db.get(CourseModule, group.course_module_id)
        if current_mod:
            course_modules = (
                await db.scalars(
                    select(CourseModule)
                    .options(selectinload(CourseModule.lessons).selectinload(Lesson.materials))
                    .where(CourseModule.course_id == current_mod.course_id)
                    .order_by(CourseModule.order_index.asc(), CourseModule.created_at.asc())
                )
            ).all()

            custom_rows = (
                await db.scalars(
                    select(GroupLessonCustomization).where(GroupLessonCustomization.group_id == group_id)
                )
            ).all()
            custom_map = {c.shared_lesson_id: c for c in custom_rows}

            for mod in course_modules:
                level_status = classify_module_level(mod, current_mod)
                mod_lessons = sorted(mod.lessons, key=lambda x: (x.order_index, x.created_at or datetime.min.replace(tzinfo=timezone.utc)))
                for l in mod_lessons:
                    custom = custom_map.get(l.id)
                    is_hidden = custom.is_hidden if custom else False
                    if is_student and (is_hidden or not l.is_published):
                        continue

                    unlock = compute_lesson_unlock_state(
                        level_status=level_status,
                        progress=progress_map.get(l.id),
                    )
                    if is_student and not unlock.is_unlocked:
                        visible_materials: list[dict] = []
                    else:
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
                        "module_id": mod.id,
                        "module_title": mod.title,
                        "module_level_code": mod.level_code,
                        "module_order_index": mod.order_index,
                        "level_status": unlock.level_status,
                        "is_unlocked": unlock.is_unlocked,
                        "is_completed": unlock.is_completed,
                        "lock_reason": unlock.lock_reason,
                        "title": (custom.custom_title if custom and custom.custom_title else l.title),
                        "original_title": l.title,
                        "description": l.description,
                        "custom_notes": (
                            None if (is_student and not unlock.is_unlocked) else (custom.custom_notes if custom else None)
                        ),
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
    if is_student:
        custom_stmt = custom_stmt.where(Lesson.is_published.is_(True))

    group_lessons = (await db.scalars(custom_stmt)).all()
    for l in group_lessons:
        unlock = compute_lesson_unlock_state(
            level_status="custom",
            progress=progress_map.get(l.id),
        )
        visible_materials = (
            []
            if (is_student and not unlock.is_unlocked)
            else [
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
            ]
        )
        output.append({
            "id": l.id,
            "source": "custom",
            "module_id": None,
            "module_title": None,
            "module_level_code": None,
            "module_order_index": None,
            "level_status": unlock.level_status,
            "is_unlocked": unlock.is_unlocked,
            "is_completed": unlock.is_completed,
            "lock_reason": unlock.lock_reason,
            "title": l.title,
            "original_title": l.title,
            "description": l.description,
            "custom_notes": None,
            "is_hidden": False,
            "order_index": l.order_index,
            "is_published": l.is_published,
            "materials": visible_materials,
        })

    return output


@router.patch("/groups/{group_id}/lessons/{lesson_id}/progress")
async def update_group_lesson_progress(
    group_id: uuid.UUID,
    lesson_id: uuid.UUID,
    body: UpdateLessonProgressRequest,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.ADMIN, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    """
    Marks a lesson as 'O'tildi' (is_completed=True -> auto-unlocks its videos, materials & assignments)
    or lets the teacher manually unlock/lock a lesson for this group.
    """
    await ensure_group_access(db, current_user, group_id, require_teach_access=True)
    group = await db.get(StudyGroup, group_id)
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")
    lesson = await db.get(Lesson, lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="Lesson not found")

    # Verify lesson belongs to this group or its current/previous course level
    if lesson.group_id is not None:
        if lesson.group_id != group_id:
            raise HTTPException(status_code=400, detail="Lesson does not belong to this group")
    elif lesson.course_module_id is not None:
        if not group.course_module_id:
            raise HTTPException(status_code=400, detail="Group is not attached to a course level")
        lesson_mod = await db.get(CourseModule, lesson.course_module_id)
        group_mod = await db.get(CourseModule, group.course_module_id)
        if not lesson_mod or not group_mod or lesson_mod.course_id != group_mod.course_id:
            raise HTTPException(status_code=400, detail="Lesson does not belong to this group's course")
        if classify_module_level(lesson_mod, group_mod) == "future_level":
            raise HTTPException(
                status_code=400,
                detail="Keyingi level darsini ochish uchun avval guruh levelini ko'taring (Upgrade).",
            )

    progress = await db.scalar(
        select(GroupLessonProgress).where(
            GroupLessonProgress.group_id == group_id,
            GroupLessonProgress.lesson_id == lesson_id,
        )
    )
    now = datetime.now(timezone.utc)
    if not progress:
        progress = GroupLessonProgress(
            group_id=group_id,
            lesson_id=lesson_id,
            is_unlocked=False,
            is_completed=False,
        )
        db.add(progress)

    if body.is_completed is not None:
        progress.is_completed = body.is_completed
        progress.completed_at = now if body.is_completed else None
        # Marking "O'tildi" automatically unlocks this lesson's video, materials & assignments
        if body.is_completed and body.is_unlocked is None:
            progress.is_unlocked = True
            if progress.unlocked_at is None:
                progress.unlocked_at = now

    if body.is_unlocked is not None:
        progress.is_unlocked = body.is_unlocked
        progress.unlocked_at = now if body.is_unlocked else None
        if not body.is_unlocked:
            progress.is_completed = False
            progress.completed_at = None

    progress.updated_by_id = current_user.id
    await db.commit()
    return {
        "group_id": group_id,
        "lesson_id": lesson_id,
        "is_unlocked": progress.is_unlocked,
        "is_completed": progress.is_completed,
    }


@router.post("/groups/{group_id}/lessons/unlock-up-to")
async def unlock_lessons_up_to(
    group_id: uuid.UUID,
    body: UnlockUpToRequest,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.ADMIN, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    """
    Bulk-unlocks all lessons up to and including `lesson_id` within the same scope
    (ideal for groups starting mid-month or mid-level).
    """
    await ensure_group_access(db, current_user, group_id, require_teach_access=True)
    group = await db.get(StudyGroup, group_id)
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")
    target = await db.get(Lesson, body.lesson_id)
    if not target:
        raise HTTPException(status_code=404, detail="Lesson not found")

    if target.group_id is not None:
        if target.group_id != group_id:
            raise HTTPException(status_code=400, detail="Lesson does not belong to this group")
        siblings = (
            await db.scalars(
                select(Lesson)
                .where(Lesson.group_id == group_id)
                .order_by(Lesson.order_index.asc(), Lesson.created_at.asc())
            )
        ).all()
    elif target.course_module_id is not None:
        if not group.course_module_id:
            raise HTTPException(status_code=400, detail="Group has no course level")
        lesson_mod = await db.get(CourseModule, target.course_module_id)
        group_mod = await db.get(CourseModule, group.course_module_id)
        if not lesson_mod or not group_mod or classify_module_level(lesson_mod, group_mod) == "future_level":
            raise HTTPException(
                status_code=400,
                detail="Keyingi level darslarini ochish uchun avval guruh levelini ko'taring.",
            )
        siblings = (
            await db.scalars(
                select(Lesson)
                .where(Lesson.course_module_id == target.course_module_id)
                .order_by(Lesson.order_index.asc(), Lesson.created_at.asc())
            )
        ).all()
    else:
        raise HTTPException(status_code=400, detail="Invalid lesson scope")

    to_unlock: list[Lesson] = []
    for item in siblings:
        to_unlock.append(item)
        if item.id == target.id:
            break

    existing_rows = (
        await db.scalars(
            select(GroupLessonProgress).where(
                GroupLessonProgress.group_id == group_id,
                GroupLessonProgress.lesson_id.in_([l.id for l in to_unlock]),
            )
        )
    ).all()
    existing_map = {r.lesson_id: r for r in existing_rows}

    now = datetime.now(timezone.utc)
    for item in to_unlock:
        prog = existing_map.get(item.id)
        if not prog:
            prog = GroupLessonProgress(group_id=group_id, lesson_id=item.id)
            db.add(prog)
        prog.is_unlocked = True
        if prog.unlocked_at is None:
            prog.unlocked_at = now
        if body.mark_completed:
            prog.is_completed = True
            if prog.completed_at is None:
                prog.completed_at = now
        prog.updated_by_id = current_user.id

    await db.commit()
    return {"group_id": group_id, "unlocked_count": len(to_unlock)}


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
    request: Request,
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

    lesson_title = lesson.title
    lesson_group_id = lesson.group_id
    await db.delete(lesson)
    await audit(
        db,
        current_user,
        "lesson.delete",
        ("lesson", lesson_id),
        f"{role_label_uz(current_user.role)} {current_user.full_name} '{lesson_title}' darsini o'chirdi",
        changes={"title": {"old": lesson_title, "new": None}, "group_id": {"old": lesson_group_id, "new": None}},
        request=request,
    )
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
