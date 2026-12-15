from __future__ import annotations

import uuid
from datetime import datetime
from typing import TYPE_CHECKING, Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
)
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin, pg_enum
from app.models.enums import MaterialType, StorageBackend

if TYPE_CHECKING:
    from app.models.assignment import Assignment
    from app.models.course import CourseModule
    from app.models.group import StudyGroup


class MediaAsset(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "media_assets"

    uploaded_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    storage_backend: Mapped[StorageBackend] = mapped_column(
        pg_enum(StorageBackend, "storage_backend"),
        nullable=False,
    )
    storage_key: Mapped[str] = mapped_column(String(512), unique=True, nullable=False)
    original_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(120), nullable=False)
    file_extension: Mapped[str] = mapped_column(String(16), nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    sha256_checksum: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)


class Lesson(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "lessons"
    __table_args__ = (
        Index("ix_lessons_group_order", "group_id", "order_index"),
        Index("ix_lessons_module_order", "course_module_id", "order_index"),
        CheckConstraint(
            "(group_id IS NOT NULL AND course_module_id IS NULL) OR "
            "(group_id IS NULL AND course_module_id IS NOT NULL)",
            name="ck_lesson_belongs_to_group_or_module",
        ),
    )

    group_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("study_groups.id", ondelete="CASCADE"),
        nullable=True,
    )
    course_module_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("course_modules.id", ondelete="CASCADE"),
        nullable=True,
    )
    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    title: Mapped[str] = mapped_column(String(220), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    order_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    is_published: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    published_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    group: Mapped[Optional["StudyGroup"]] = relationship(back_populates="lessons")
    course_module: Mapped[Optional["CourseModule"]] = relationship(back_populates="lessons")
    materials: Mapped[list["LessonMaterial"]] = relationship(
        back_populates="lesson",
        cascade="all, delete-orphan",
        order_by="LessonMaterial.order_index",
    )
    assignments: Mapped[list["Assignment"]] = relationship(back_populates="lesson")


class LessonMaterial(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "lesson_materials"
    __table_args__ = (
        Index("ix_lesson_materials_lesson_order", "lesson_id", "order_index"),
        CheckConstraint(
            "(material_type = 'youtube_video' AND youtube_url IS NOT NULL) OR "
            "(material_type != 'youtube_video' AND media_asset_id IS NOT NULL)",
            name="ck_material_source_matches_type",
        ),
    )

    lesson_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("lessons.id", ondelete="CASCADE"),
        nullable=False,
    )
    # When set on a shared module lesson, this material is an individual addition visible ONLY in that group
    override_group_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("study_groups.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    title: Mapped[str] = mapped_column(String(220), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    material_type: Mapped[MaterialType] = mapped_column(
        pg_enum(MaterialType, "material_type"),
        nullable=False,
    )

    media_asset_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("media_assets.id", ondelete="RESTRICT"),
        nullable=True,
    )
    youtube_url: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    youtube_video_id: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    duration_seconds: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)

    order_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    is_downloadable: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)

    lesson: Mapped["Lesson"] = relationship(back_populates="materials")
    media_asset: Mapped[Optional["MediaAsset"]] = relationship()
    video_questions: Mapped[list["VideoReminderQuestion"]] = relationship(
        back_populates="material",
        cascade="all, delete-orphan",
    )


class VideoReminderQuestion(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "video_reminder_questions"
    __table_args__ = (
        Index("ix_video_questions_student_material", "student_id", "material_id", "timestamp_seconds"),
        CheckConstraint(
            "timestamp_seconds IS NULL OR timestamp_seconds >= 0",
            name="ck_video_question_timestamp_non_negative",
        ),
    )

    student_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    material_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("lesson_materials.id", ondelete="CASCADE"),
        nullable=False,
    )
    question_text: Mapped[str] = mapped_column(Text, nullable=False)
    timestamp_seconds: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    is_resolved: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    material: Mapped["LessonMaterial"] = relationship(back_populates="video_questions")
