from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Any, Optional

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin, pg_enum
from app.models.enums import AssignmentType

if TYPE_CHECKING:
    from app.models.group import StudyGroup
    from app.models.user import User


class StudentRequest(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Training-center student requests: freeze, group transfer, support class, payment extension, certificate."""

    __tablename__ = "student_requests"
    __table_args__ = (
        Index("ix_student_requests_student_status", "student_id", "status"),
        Index("ix_student_requests_status_created", "status", "created_at"),
    )

    student_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    group_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("study_groups.id", ondelete="SET NULL"),
        nullable=True,
    )
    request_type: Mapped[str] = mapped_column(String(40), nullable=False)
    status: Mapped[str] = mapped_column(String(20), default="pending", server_default="pending", nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    details: Mapped[str] = mapped_column(Text, nullable=False)
    desired_date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    extra_days: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)

    reviewed_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    reviewed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    review_note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    student: Mapped["User"] = relationship(foreign_keys=[student_id])
    group: Mapped[Optional["StudyGroup"]] = relationship()
    reviewed_by: Mapped[Optional["User"]] = relationship(foreign_keys=[reviewed_by_id])


class Announcement(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Announcements & notifications targeted to all users, students, teachers, or a specific study group."""

    __tablename__ = "announcements"
    __table_args__ = (
        Index("ix_announcements_scope_created", "target_scope", "created_at"),
        Index("ix_announcements_group", "target_group_id"),
    )

    title: Mapped[str] = mapped_column(String(200), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    priority: Mapped[str] = mapped_column(String(20), default="normal", server_default="normal", nullable=False)
    target_scope: Mapped[str] = mapped_column(String(20), default="all", server_default="all", nullable=False)
    target_group_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("study_groups.id", ondelete="CASCADE"),
        nullable=True,
    )
    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )

    target_group: Mapped[Optional["StudyGroup"]] = relationship()
    created_by: Mapped[Optional["User"]] = relationship(foreign_keys=[created_by_id])


class AnnouncementRead(UUIDPrimaryKeyMixin, Base):
    """Tracks which users have read an announcement for unread bell counts."""

    __tablename__ = "announcement_reads"
    __table_args__ = (
        UniqueConstraint("announcement_id", "user_id", name="uq_announcement_read_user"),
        Index("ix_announcement_reads_user", "user_id"),
    )

    announcement_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("announcements.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    read_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class AssignmentTemplate(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Reusable assignment library ('Topshiriqlar bazasi') shareable across study groups."""

    __tablename__ = "assignment_templates"
    __table_args__ = (Index("ix_assignment_templates_type_created", "assignment_type", "created_at"),)

    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    is_shared: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", nullable=False)
    subject: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    title: Mapped[str] = mapped_column(String(220), nullable=False)
    instructions: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    assignment_type: Mapped[AssignmentType] = mapped_column(
        pg_enum(AssignmentType, "assignment_type"),
        nullable=False,
    )
    max_score: Mapped[Decimal] = mapped_column(Numeric(6, 2), default=Decimal("100.00"), nullable=False)
    settings_json: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, nullable=False)
    python_config_json: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB, nullable=True)
    ielts_sections_json: Mapped[Optional[list[dict[str, Any]]]] = mapped_column(JSONB, nullable=True)

    created_by: Mapped[Optional["User"]] = relationship(foreign_keys=[created_by_id])
