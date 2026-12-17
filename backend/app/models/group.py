from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, Numeric, String, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin, pg_enum
from app.models.enums import AccessOverride, EnrollmentStatus

if TYPE_CHECKING:
    from app.models.assignment import Assignment
    from app.models.course import CourseModule
    from app.models.lesson import Lesson
    from app.models.reminder import TeacherReminder
    from app.models.user import User


class StudyGroup(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "study_groups"

    name: Mapped[str] = mapped_column(String(180), nullable=False)
    code: Mapped[str] = mapped_column(String(32), unique=True, nullable=False, index=True)
    subject: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    monthly_fee: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    is_archived: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    course_module_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("course_modules.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )

    python_compiler_override: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    ielts_module_override: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    server_video_upload_override: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)

    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )

    course_module: Mapped[Optional["CourseModule"]] = relationship(back_populates="groups")
    teachers: Mapped[list["GroupTeacher"]] = relationship(
        back_populates="group",
        cascade="all, delete-orphan",
    )
    enrollments: Mapped[list["GroupEnrollment"]] = relationship(
        back_populates="group",
        cascade="all, delete-orphan",
    )
    lessons: Mapped[list["Lesson"]] = relationship(
        back_populates="group",
        cascade="all, delete-orphan",
        order_by="Lesson.order_index",
    )
    assignments: Mapped[list["Assignment"]] = relationship(
        back_populates="group",
        cascade="all, delete-orphan",
    )
    reminders: Mapped[list["TeacherReminder"]] = relationship(back_populates="group")


class GroupTeacher(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "group_teachers"
    __table_args__ = (
        UniqueConstraint("group_id", "teacher_id", name="uq_group_teacher"),
        Index("ix_group_teachers_teacher_id", "teacher_id"),
    )

    group_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("study_groups.id", ondelete="CASCADE"),
        nullable=False,
    )
    teacher_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    is_primary: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    assigned_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    group: Mapped["StudyGroup"] = relationship(back_populates="teachers")
    teacher: Mapped["User"] = relationship(back_populates="teaching_groups")


class GroupEnrollment(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "group_enrollments"
    __table_args__ = (
        UniqueConstraint("group_id", "student_id", name="uq_group_student"),
        Index("ix_group_enrollments_student_status", "student_id", "status"),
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
    status: Mapped[EnrollmentStatus] = mapped_column(
        pg_enum(EnrollmentStatus, "enrollment_status"),
        default=EnrollmentStatus.ACTIVE,
        nullable=False,
    )
    access_override: Mapped[AccessOverride] = mapped_column(
        pg_enum(AccessOverride, "access_override"),
        default=AccessOverride.AUTO,
        server_default="auto",
        nullable=False,
    )
    access_override_until: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    custom_monthly_fee: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    discount_percent: Mapped[int] = mapped_column(Integer, default=0, server_default="0", nullable=False)
    billing_start_month: Mapped[Optional[str]] = mapped_column(String(7), nullable=True)
    billing_end_month: Mapped[Optional[str]] = mapped_column(String(7), nullable=True)
    enrolled_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    enrolled_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    group: Mapped["StudyGroup"] = relationship(back_populates="enrollments")
    student: Mapped["User"] = relationship(
        back_populates="enrollments",
        foreign_keys=[student_id],
    )
