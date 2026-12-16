from __future__ import annotations

import uuid
from typing import Callable, Literal

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import decode_token
from app.models.enums import EnrollmentStatus, UserRole
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.lesson import Lesson
from app.models.user import User
from app.services.feature_service import resolve_group_features
from app.services.payment_service import evaluate_student_group_access

bearer_scheme = HTTPBearer(auto_error=False)
FeatureFlag = Literal[
    "python_compiler_enabled",
    "ielts_module_enabled",
    "server_video_upload_enabled",
]


PASSWORD_CHANGE_ALLOWED_PATHS = {
    "/api/v1/auth/me",
    "/api/v1/auth/change-password",
    "/api/v1/auth/refresh",
    "/api/v1/auth/logout",
}


async def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
) -> User:
    if not credentials:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing bearer token")

    try:
        payload = decode_token(credentials.credentials, expected_type="access")
        user_id = uuid.UUID(payload["sub"])
    except (ValueError, KeyError):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token")

    user = await db.get(User, user_id)
    if not user or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Account inactive or not found")

    if user.must_change_password and request.url.path.rstrip("/") not in PASSWORD_CHANGE_ALLOWED_PATHS:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "PASSWORD_CHANGE_REQUIRED",
                "message": "Davom etish uchun avval boshlang'ich parolingizni o'zgartiring.",
            },
        )
    return user


def require_roles(*allowed_roles: UserRole) -> Callable:
    async def _guard(current_user: User = Depends(get_current_user)) -> User:
        if current_user.role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Insufficient role permissions",
            )
        return current_user

    return _guard


async def ensure_group_access(
    db: AsyncSession,
    user: User,
    group_id: uuid.UUID,
    *,
    require_teach_access: bool = False,
    check_payment_lock: bool = True,
) -> None:
    if user.role in {UserRole.SUPER_ADMIN, UserRole.ADMIN}:
        return

    if user.role == UserRole.TEACHER:
        exists = await db.scalar(
            select(GroupTeacher.id).where(
                GroupTeacher.group_id == group_id,
                GroupTeacher.teacher_id == user.id,
            )
        )
        if not exists:
            raise HTTPException(status_code=403, detail="Teacher is not assigned to this group")
        return

    if require_teach_access:
        raise HTTPException(status_code=403, detail="Teacher privileges required")

    enrolled = await db.scalar(
        select(GroupEnrollment.id).where(
            GroupEnrollment.group_id == group_id,
            GroupEnrollment.student_id == user.id,
            GroupEnrollment.status == EnrollmentStatus.ACTIVE,
        )
    )
    if not enrolled:
        raise HTTPException(status_code=403, detail="Student is not enrolled in this group")

    if check_payment_lock:
        access = await evaluate_student_group_access(db, user.id, group_id)
        if access.is_blocked:
            raise HTTPException(
                status_code=status.HTTP_402_PAYMENT_REQUIRED,
                detail=access.reason or "Tuition payment required to access lessons.",
            )


async def ensure_lesson_access(
    db: AsyncSession,
    user: User,
    lesson: Lesson,
    *,
    require_teach_access: bool = False,
    override_group_id: uuid.UUID | None = None,
) -> None:
    """Unified RBAC + Payment Lock guard for both group-custom lessons and shared CourseModule lessons."""
    if user.role in {UserRole.SUPER_ADMIN, UserRole.ADMIN}:
        return

    if lesson.group_id is not None:
        await ensure_group_access(db, user, lesson.group_id, require_teach_access=require_teach_access)
        return

    if override_group_id is not None:
        await ensure_group_access(db, user, override_group_id, require_teach_access=require_teach_access)
        return

    if lesson.course_module_id is None:
        raise HTTPException(status_code=404, detail="Lesson scope not found")

    if user.role == UserRole.TEACHER:
        if require_teach_access:
            raise HTTPException(
                status_code=403,
                detail="Only Super Admin can edit master shared course materials; use group-specific additions instead.",
            )
        assigned = await db.scalar(
            select(GroupTeacher.id)
            .join(StudyGroup, StudyGroup.id == GroupTeacher.group_id)
            .where(
                GroupTeacher.teacher_id == user.id,
                StudyGroup.course_module_id == lesson.course_module_id,
            )
        )
        if not assigned:
            raise HTTPException(status_code=403, detail="Teacher does not have a group on this course level")
        return

    if require_teach_access:
        raise HTTPException(status_code=403, detail="Teacher privileges required")

    group_ids = (
        await db.scalars(
            select(GroupEnrollment.group_id)
            .join(StudyGroup, StudyGroup.id == GroupEnrollment.group_id)
            .where(
                GroupEnrollment.student_id == user.id,
                GroupEnrollment.status == EnrollmentStatus.ACTIVE,
                StudyGroup.course_module_id == lesson.course_module_id,
            )
        )
    ).all()
    if not group_ids:
        raise HTTPException(status_code=403, detail="Student is not enrolled in a group using this course level")

    last_block_reason: str | None = None
    for gid in group_ids:
        access = await evaluate_student_group_access(db, user.id, gid)
        if not access.is_blocked:
            return
        last_block_reason = access.reason

    raise HTTPException(
        status_code=status.HTTP_402_PAYMENT_REQUIRED,
        detail=last_block_reason or "Tuition payment required to access course materials.",
    )


async def ensure_group_feature_enabled(
    db: AsyncSession,
    user: User,
    group_id: uuid.UUID,
    feature: FeatureFlag,
) -> None:
    if user.role in {UserRole.SUPER_ADMIN, UserRole.ADMIN}:
        return

    teacher_id = user.id if user.role == UserRole.TEACHER else None
    effective = await resolve_group_features(db, group_id, acting_teacher_id=teacher_id)
    if not getattr(effective, feature, False):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Feature '{feature}' is not enabled for this teacher/group",
        )
