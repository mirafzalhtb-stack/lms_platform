from __future__ import annotations

import uuid
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.permissions import require_roles
from app.models.enums import ReminderPriority, UserRole
from app.models.reminder import TeacherReminder
from app.models.user import User

router = APIRouter(
    prefix="/reminders",
    tags=["Teacher Reminders"],
    dependencies=[Depends(require_roles(UserRole.TEACHER))],
)


class ReminderCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    notes: str | None = None
    group_id: uuid.UUID | None = None
    priority: ReminderPriority = ReminderPriority.MEDIUM
    due_at: datetime | None = None


class ReminderUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    notes: str | None = None
    priority: ReminderPriority | None = None
    due_at: datetime | None = None
    is_completed: bool | None = None


@router.get("")
async def list_reminders(
    teacher: User = Depends(require_roles(UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(TeacherReminder)
        .where(TeacherReminder.teacher_id == teacher.id)
        .order_by(TeacherReminder.is_completed.asc(), TeacherReminder.due_at.asc().nullslast())
    )
    rows = (await db.scalars(stmt)).all()
    return [
        {
            "id": r.id,
            "title": r.title,
            "notes": r.notes,
            "group_id": r.group_id,
            "priority": r.priority,
            "due_at": r.due_at,
            "is_completed": r.is_completed,
        }
        for r in rows
    ]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_reminder(
    body: ReminderCreate,
    teacher: User = Depends(require_roles(UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    reminder = TeacherReminder(teacher_id=teacher.id, **body.model_dump())
    db.add(reminder)
    await db.commit()
    return {"id": reminder.id, "title": reminder.title, "is_completed": reminder.is_completed}


@router.patch("/{reminder_id}")
async def update_reminder(
    reminder_id: uuid.UUID,
    body: ReminderUpdate,
    teacher: User = Depends(require_roles(UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    reminder = await db.get(TeacherReminder, reminder_id)
    if not reminder or reminder.teacher_id != teacher.id:
        raise HTTPException(status_code=404, detail="Reminder not found")

    for field, value in body.model_dump(exclude_unset=True).items():
        setattr(reminder, field, value)
    if body.is_completed is True:
        reminder.completed_at = datetime.now(timezone.utc)
    elif body.is_completed is False:
        reminder.completed_at = None

    await db.commit()
    return {"id": reminder.id, "is_completed": reminder.is_completed}


@router.delete("/{reminder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_reminder(
    reminder_id: uuid.UUID,
    teacher: User = Depends(require_roles(UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    reminder = await db.get(TeacherReminder, reminder_id)
    if not reminder or reminder.teacher_id != teacher.id:
        raise HTTPException(status_code=404, detail="Reminder not found")
    await db.delete(reminder)
    await db.commit()
