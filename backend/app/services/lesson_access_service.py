from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Literal

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.course import CourseModule, GroupLessonProgress
from app.models.group import StudyGroup
from app.models.lesson import Lesson
from app.services.payment_service import evaluate_student_group_access

LevelStatus = Literal["previous_level", "current_level", "future_level", "custom"]


@dataclass(frozen=True)
class LessonUnlockState:
    level_status: LevelStatus
    is_unlocked: bool
    is_completed: bool
    lock_reason: str | None


def compute_lesson_unlock_state(
    *,
    level_status: LevelStatus,
    progress: GroupLessonProgress | None,
) -> LessonUnlockState:
    """
    Determines whether a lesson (its videos, materials, and linked assignments) is open for a group:
      - future_level: ALWAYS locked until the group is upgraded to that level.
      - previous_level: unlocked by default (the group already completed/passed that level),
        unless a teacher explicitly saved is_unlocked=False.
      - current_level & custom: locked by default until teacher marks 'O'tildi' (is_completed=True)
        or manually unlocks it (is_unlocked=True).
    """
    if level_status == "future_level":
        return LessonUnlockState(
            level_status="future_level",
            is_unlocked=False,
            is_completed=False,
            lock_reason="Keyingi level darsi — guruh ushbu darajaga o'tkazilganda ochiladi.",
        )

    if level_status == "previous_level":
        if progress is not None:
            unlocked = bool(progress.is_unlocked or progress.is_completed)
            completed = bool(progress.is_completed)
        else:
            unlocked = True
            completed = True
        return LessonUnlockState(
            level_status="previous_level",
            is_unlocked=unlocked,
            is_completed=completed,
            lock_reason=None if unlocked else "Ustoz ushbu darsni vaqtincha yopib qo'ygan.",
        )

    # current_level or custom
    is_completed = bool(progress.is_completed) if progress else False
    is_unlocked = bool(progress.is_unlocked or is_completed) if progress else False
    return LessonUnlockState(
        level_status=level_status,
        is_unlocked=is_unlocked,
        is_completed=is_completed,
        lock_reason=(
            None
            if is_unlocked
            else "Dars hali o'tilmagan — ustoz 'O'tildi' deb belgilaganda yoki qo'lda ochganda ko'rinadi."
        ),
    )


def classify_module_level(
    lesson_module: CourseModule,
    group_module: CourseModule,
) -> LevelStatus:
    """Compares a lesson's module against the group's current module within the same course."""
    if lesson_module.id == group_module.id:
        return "current_level"
    if lesson_module.course_id != group_module.course_id:
        return "future_level"
    if lesson_module.order_index < group_module.order_index:
        return "previous_level"
    if lesson_module.order_index > group_module.order_index:
        return "future_level"
    # Same order_index tie-breaker: treat other module as future unless upgraded explicitly
    return "future_level"


async def is_lesson_unlocked_for_group(
    db: AsyncSession,
    group: StudyGroup,
    lesson: Lesson,
) -> LessonUnlockState:
    """Evaluates whether `lesson` is currently unlocked for `group`."""
    progress = await db.scalar(
        select(GroupLessonProgress).where(
            GroupLessonProgress.group_id == group.id,
            GroupLessonProgress.lesson_id == lesson.id,
        )
    )

    if lesson.group_id is not None:
        if lesson.group_id != group.id:
            return LessonUnlockState(
                level_status="custom",
                is_unlocked=False,
                is_completed=False,
                lock_reason="Dars boshqa guruhga tegishli.",
            )
        return compute_lesson_unlock_state(level_status="custom", progress=progress)

    if lesson.course_module_id is None or group.course_module_id is None:
        return LessonUnlockState(
            level_status="future_level",
            is_unlocked=False,
            is_completed=False,
            lock_reason="Guruhga kurs leveli biriktirilmagan.",
        )

    lesson_module = await db.get(CourseModule, lesson.course_module_id)
    group_module = await db.get(CourseModule, group.course_module_id)
    if not lesson_module or not group_module:
        return LessonUnlockState(
            level_status="future_level",
            is_unlocked=False,
            is_completed=False,
            lock_reason="Kurs leveli topilmadi.",
        )

    level_status = classify_module_level(lesson_module, group_module)
    return compute_lesson_unlock_state(level_status=level_status, progress=progress)


async def ensure_student_lesson_and_payment_access(
    db: AsyncSession,
    student_id: uuid.UUID,
    group_id: uuid.UUID,
    lesson_id: uuid.UUID | None = None,
) -> None:
    """
    Per-student access check combining payment lock (evaluate_student_group_access)
    and lesson progression lock (is_lesson_unlocked_for_group).
    Raises 403 with PAYMENT_BLOCKED or LESSON_LOCKED when access is denied.
    """
    access = await evaluate_student_group_access(db, student_id, group_id)
    if access.is_blocked:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "PAYMENT_BLOCKED",
                "message": access.reason
                or "To'lov amalga oshirilmaganligi sababli darslar va testlar bloklangan.",
            },
        )

    if lesson_id is not None:
        group = await db.get(StudyGroup, group_id)
        lesson = await db.get(Lesson, lesson_id)
        if group and lesson:
            unlock = await is_lesson_unlocked_for_group(db, group, lesson)
            if not unlock.is_unlocked:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail={
                        "code": "LESSON_LOCKED",
                        "message": unlock.lock_reason
                        or "Ushbu topshiriq biriktirilgan dars hali ochilmagan.",
                    },
                )


async def get_group_unlocked_lesson_ids(
    db: AsyncSession,
    group_id: uuid.UUID,
    lesson_ids: list[uuid.UUID],
) -> dict[uuid.UUID, LessonUnlockState]:
    """Batch-evaluates unlock state for a list of lesson IDs within a group."""
    if not lesson_ids:
        return {}

    group = await db.get(StudyGroup, group_id)
    if not group:
        return {}

    group_module = await db.get(CourseModule, group.course_module_id) if group.course_module_id else None
    lessons = (await db.scalars(select(Lesson).where(Lesson.id.in_(lesson_ids)))).all()
    progress_rows = (
        await db.scalars(
            select(GroupLessonProgress).where(
                GroupLessonProgress.group_id == group_id,
                GroupLessonProgress.lesson_id.in_(lesson_ids),
            )
        )
    ).all()
    progress_map = {p.lesson_id: p for p in progress_rows}

    module_ids = {l.course_module_id for l in lessons if l.course_module_id}
    modules_map = (
        {
            m.id: m
            for m in (
                await db.scalars(select(CourseModule).where(CourseModule.id.in_(module_ids)))
            ).all()
        }
        if module_ids
        else {}
    )

    result: dict[uuid.UUID, LessonUnlockState] = {}
    for lesson in lessons:
        prog = progress_map.get(lesson.id)
        if lesson.group_id is not None:
            status: LevelStatus = "custom"
            if lesson.group_id != group_id:
                result[lesson.id] = LessonUnlockState("custom", False, False, "Dars boshqa guruhga tegishli.")
                continue
        elif group_module and lesson.course_module_id in modules_map:
            status = classify_module_level(modules_map[lesson.course_module_id], group_module)
        else:
            status = "future_level"
        result[lesson.id] = compute_lesson_unlock_state(level_status=status, progress=prog)

    return result
