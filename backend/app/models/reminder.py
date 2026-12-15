from __future__ import annotations

import uuid
from datetime import datetime
from typing import TYPE_CHECKING, Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, String, Text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin, pg_enum
from app.models.enums import ReminderPriority

if TYPE_CHECKING:
    from app.models.group import StudyGroup
    from app.models.user import User


class TeacherReminder(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "teacher_reminders"
    __table_args__ = (
        Index("ix_teacher_reminders_owner_due", "teacher_id", "is_completed", "due_at"),
    )

    teacher_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    group_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("study_groups.id", ondelete="SET NULL"),
        nullable=True,
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    priority: Mapped[ReminderPriority] = mapped_column(
        pg_enum(ReminderPriority, "reminder_priority"),
        default=ReminderPriority.MEDIUM,
        nullable=False,
    )
    due_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    is_completed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    completed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    teacher: Mapped["User"] = relationship(back_populates="reminders")
    group: Mapped[Optional["StudyGroup"]] = relationship(back_populates="reminders")
