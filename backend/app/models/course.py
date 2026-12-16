from __future__ import annotations

import uuid
from datetime import datetime
from typing import TYPE_CHECKING, Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin

if TYPE_CHECKING:
    from app.models.group import StudyGroup
    from app.models.lesson import Lesson


class Course(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Top-level curriculum course (e.g., General English, Python Track, IELTS)."""

    __tablename__ = "courses"

    title: Mapped[str] = mapped_column(String(200), nullable=False)
    code: Mapped[str] = mapped_column(String(32), unique=True, nullable=False, index=True)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )

    modules: Mapped[list["CourseModule"]] = relationship(
        back_populates="course",
        cascade="all, delete-orphan",
        order_by="CourseModule.order_index",
    )


class CourseModule(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Level/Module inside a Course (e.g., Level 1 Beginner .. Level 6 Advanced)."""

    __tablename__ = "course_modules"
    __table_args__ = (Index("ix_course_modules_course_order", "course_id", "order_index"),)

    course_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("courses.id", ondelete="CASCADE"),
        nullable=False,
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    level_code: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    order_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    course: Mapped["Course"] = relationship(back_populates="modules")
    lessons: Mapped[list["Lesson"]] = relationship(
        back_populates="course_module",
        cascade="all, delete-orphan",
        order_by="Lesson.order_index",
    )
    groups: Mapped[list["StudyGroup"]] = relationship(back_populates="course_module")


class GroupLessonCustomization(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Allows each teacher/group to customize a shared CourseModule lesson individually."""

    __tablename__ = "group_lesson_customizations"
    __table_args__ = (
        UniqueConstraint("group_id", "shared_lesson_id", name="uq_group_shared_lesson_custom"),
    )

    group_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("study_groups.id", ondelete="CASCADE"),
        nullable=False,
    )
    shared_lesson_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("lessons.id", ondelete="CASCADE"),
        nullable=False,
    )
    is_hidden: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    custom_title: Mapped[Optional[str]] = mapped_column(String(220), nullable=True)
    custom_notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    updated_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )


class GroupLessonProgress(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Tracks per-group lesson unlock & completion ('O'tildi') status for shared and custom lessons."""

    __tablename__ = "group_lesson_progress"
    __table_args__ = (
        UniqueConstraint("group_id", "lesson_id", name="uq_group_lesson_progress"),
        Index("ix_group_lesson_progress_group", "group_id"),
    )

    group_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("study_groups.id", ondelete="CASCADE"),
        nullable=False,
    )
    lesson_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("lessons.id", ondelete="CASCADE"),
        nullable=False,
    )
    is_unlocked: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="false", nullable=False
    )
    is_completed: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="false", nullable=False
    )
    unlocked_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    updated_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
