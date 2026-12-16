from __future__ import annotations

import uuid
from datetime import time
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from app.core.database import get_db
from app.core.permissions import ensure_group_access, get_current_user, require_roles
from app.models.course import CourseModule
from app.models.enums import EnrollmentStatus, UserRole
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.schedule import ScheduleEntry
from app.models.user import User

router = APIRouter(prefix="/schedule", tags=["Schedule / Raspisaniya"])


class ScheduleCreateRequest(BaseModel):
    group_id: uuid.UUID
    teacher_id: uuid.UUID | None = None
    day_of_week: int = Field(ge=0, le=6)  # 0=Monday .. 6=Sunday
    start_time: time
    end_time: time
    room_or_link: str | None = Field(default=None, max_length=200)
    note: str | None = Field(default=None, max_length=255)

    @model_validator(mode="after")
    def check_times(self):
        if self.end_time <= self.start_time:
            raise ValueError("end_time must be after start_time")
        return self


class ScheduleUpdateRequest(BaseModel):
    day_of_week: int | None = Field(default=None, ge=0, le=6)
    start_time: time | None = None
    end_time: time | None = None
    room_or_link: str | None = Field(default=None, max_length=200)
    note: str | None = Field(default=None, max_length=255)
    is_active: bool | None = None


@router.get("")
async def list_schedule(
    group_id: uuid.UUID | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(ScheduleEntry)
        .options(
            joinedload(ScheduleEntry.group)
            .joinedload(StudyGroup.course_module)
            .joinedload(CourseModule.course),
            joinedload(ScheduleEntry.teacher),
        )
        .where(ScheduleEntry.is_active.is_(True))
        .order_by(ScheduleEntry.day_of_week.asc(), ScheduleEntry.start_time.asc())
    )

    if current_user.role == UserRole.TEACHER:
        group_ids = (
            await db.scalars(select(GroupTeacher.group_id).where(GroupTeacher.teacher_id == current_user.id))
        ).all()
        stmt = stmt.where(ScheduleEntry.group_id.in_(group_ids)) if group_ids else stmt.where(False)
    elif current_user.role == UserRole.STUDENT:
        group_ids = (
            await db.scalars(
                select(GroupEnrollment.group_id).where(
                    GroupEnrollment.student_id == current_user.id,
                    GroupEnrollment.status == EnrollmentStatus.ACTIVE,
                )
            )
        ).all()
        stmt = stmt.where(ScheduleEntry.group_id.in_(group_ids)) if group_ids else stmt.where(False)

    if group_id:
        stmt = stmt.where(ScheduleEntry.group_id == group_id)

    rows = (await db.scalars(stmt)).all()
    results = []
    for e in rows:
        grp = e.group
        mod = grp.course_module if grp else None
        course = mod.course if mod else None
        subject = (grp.subject if grp and grp.subject else None) or (course.title if course else None)
        results.append({
            "id": e.id,
            "group_id": e.group_id,
            "group_name": grp.name if grp else "",
            "group_code": grp.code if grp else "",
            "subject": subject,
            "course_title": course.title if course else None,
            "module_title": mod.title if mod else None,
            "teacher_id": e.teacher_id,
            "teacher_name": e.teacher.full_name if e.teacher else None,
            "day_of_week": e.day_of_week,
            "start_time": e.start_time.strftime("%H:%M"),
            "end_time": e.end_time.strftime("%H:%M"),
            "room_or_link": e.room_or_link,
            "note": e.note,
        })
    return results


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_schedule_entry(
    body: ScheduleCreateRequest,
    current_user: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    await ensure_group_access(db, current_user, body.group_id, require_teach_access=True)
    teacher_id = body.teacher_id or (current_user.id if current_user.role == UserRole.TEACHER else None)
    entry = ScheduleEntry(
        group_id=body.group_id,
        teacher_id=teacher_id,
        day_of_week=body.day_of_week,
        start_time=body.start_time,
        end_time=body.end_time,
        room_or_link=body.room_or_link,
        note=body.note,
    )
    db.add(entry)
    await db.commit()
    return {"id": entry.id, "day_of_week": entry.day_of_week}


@router.patch("/{entry_id}")
async def update_schedule_entry(
    entry_id: uuid.UUID,
    body: ScheduleUpdateRequest,
    current_user: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    entry = await db.get(ScheduleEntry, entry_id)
    if not entry:
        raise HTTPException(status_code=404, detail="Schedule entry not found")
    await ensure_group_access(db, current_user, entry.group_id, require_teach_access=True)
    for field, value in body.model_dump(exclude_unset=True).items():
        setattr(entry, field, value)
    if entry.end_time <= entry.start_time:
        raise HTTPException(status_code=400, detail="end_time must be after start_time")
    await db.commit()
    return {"id": entry.id}


@router.delete("/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_schedule_entry(
    entry_id: uuid.UUID,
    current_user: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    entry = await db.get(ScheduleEntry, entry_id)
    if not entry:
        raise HTTPException(status_code=404, detail="Schedule entry not found")
    await ensure_group_access(db, current_user, entry.group_id, require_teach_access=True)
    await db.delete(entry)
    await db.commit()
