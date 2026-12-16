from __future__ import annotations

import uuid
from datetime import date
from typing import TYPE_CHECKING, Optional

from sqlalchemy import Date, ForeignKey, Index, Integer, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin, pg_enum
from app.models.enums import AttendanceStatus

if TYPE_CHECKING:
    from app.models.group import StudyGroup
    from app.models.user import User


class AttendanceRecord(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Per-session daily attendance record for a student inside a study group."""

    __tablename__ = "attendance_records"
    __table_args__ = (
        UniqueConstraint("group_id", "student_id", "session_date", name="uq_attendance_group_student_date"),
        Index("ix_attendance_group_date", "group_id", "session_date"),
        Index("ix_attendance_student_date", "student_id", "session_date"),
    )

    group_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("study_groups.id", ondelete="CASCADE"),
        nullable=False,
    )
    student_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    session_date: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[AttendanceStatus] = mapped_column(
        pg_enum(AttendanceStatus, "attendance_status"),
        default=AttendanceStatus.PRESENT,
        nullable=False,
    )
    activity_score: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    note: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    marked_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )

    group: Mapped["StudyGroup"] = relationship()
    student: Mapped["User"] = relationship(foreign_keys=[student_id])
