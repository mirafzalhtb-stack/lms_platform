from __future__ import annotations

import uuid
from dataclasses import dataclass
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.group import GroupTeacher, StudyGroup
from app.models.user import TeacherFeaturePermission


@dataclass(frozen=True)
class EffectiveFeatures:
    python_compiler_enabled: bool = False
    ielts_module_enabled: bool = False
    server_video_upload_enabled: bool = False


async def get_teacher_default_features(
    db: AsyncSession, teacher_id: uuid.UUID
) -> EffectiveFeatures:
    perms = await db.get(TeacherFeaturePermission, teacher_id)
    if not perms:
        return EffectiveFeatures()
    return EffectiveFeatures(
        python_compiler_enabled=perms.python_compiler_enabled,
        ielts_module_enabled=perms.ielts_module_enabled,
        server_video_upload_enabled=perms.server_video_upload_enabled,
    )


async def resolve_group_features(
    db: AsyncSession,
    group_id: uuid.UUID,
    acting_teacher_id: uuid.UUID | None = None,
) -> EffectiveFeatures:
    group = await db.get(StudyGroup, group_id)
    if not group:
        return EffectiveFeatures()

    teacher_id = acting_teacher_id
    if teacher_id is None:
        stmt = (
            select(GroupTeacher.teacher_id)
            .where(GroupTeacher.group_id == group_id)
            .order_by(GroupTeacher.is_primary.desc())
            .limit(1)
        )
        teacher_id = await db.scalar(stmt)

    base = (
        await get_teacher_default_features(db, teacher_id)
        if teacher_id
        else EffectiveFeatures()
    )

    return EffectiveFeatures(
        python_compiler_enabled=(
            group.python_compiler_override
            if group.python_compiler_override is not None
            else base.python_compiler_enabled
        ),
        ielts_module_enabled=(
            group.ielts_module_override
            if group.ielts_module_override is not None
            else base.ielts_module_enabled
        ),
        server_video_upload_enabled=(
            group.server_video_upload_override
            if group.server_video_upload_override is not None
            else base.server_video_upload_enabled
        ),
    )
