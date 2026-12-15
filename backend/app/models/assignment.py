from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Any, Optional

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin, pg_enum
from app.models.enums import AssignmentType, IeltsQuestionType

if TYPE_CHECKING:
    from app.models.group import StudyGroup
    from app.models.lesson import Lesson, MediaAsset
    from app.models.submission import Submission


class Assignment(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "assignments"
    __table_args__ = (
        Index("ix_assignments_group_due", "group_id", "is_published", "due_at"),
    )

    group_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("study_groups.id", ondelete="CASCADE"),
        nullable=False,
    )
    lesson_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("lessons.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )

    title: Mapped[str] = mapped_column(String(220), nullable=False)
    instructions: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    assignment_type: Mapped[AssignmentType] = mapped_column(
        pg_enum(AssignmentType, "assignment_type"),
        nullable=False,
    )
    max_score: Mapped[Decimal] = mapped_column(Numeric(6, 2), default=Decimal("100.00"), nullable=False)
    due_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    allow_late_submission: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    is_published: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    settings_json: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, nullable=False)

    group: Mapped["StudyGroup"] = relationship(back_populates="assignments")
    lesson: Mapped[Optional["Lesson"]] = relationship(back_populates="assignments")
    python_config: Mapped[Optional["PythonTaskConfig"]] = relationship(
        back_populates="assignment",
        uselist=False,
        cascade="all, delete-orphan",
    )
    ielts_sections: Mapped[list["IeltsSection"]] = relationship(
        back_populates="assignment",
        cascade="all, delete-orphan",
        order_by="IeltsSection.order_index",
    )
    submissions: Mapped[list["Submission"]] = relationship(
        back_populates="assignment",
        cascade="all, delete-orphan",
    )


class PythonTaskConfig(TimestampMixin, Base):
    __tablename__ = "python_task_configs"

    assignment_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("assignments.id", ondelete="CASCADE"),
        primary_key=True,
    )
    starter_code: Mapped[str] = mapped_column(Text, default="", nullable=False)
    reference_solution: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    time_limit_ms: Mapped[int] = mapped_column(Integer, default=5000, nullable=False)
    test_cases: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, default=list, nullable=False)

    assignment: Mapped["Assignment"] = relationship(back_populates="python_config")


class IeltsSection(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "ielts_sections"
    __table_args__ = (Index("ix_ielts_sections_assignment_order", "assignment_id", "order_index"),)

    assignment_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("assignments.id", ondelete="CASCADE"),
        nullable=False,
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    instructions: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    passage_text: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    stimulus_asset_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("media_assets.id", ondelete="SET NULL"),
        nullable=True,
    )
    order_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    assignment: Mapped["Assignment"] = relationship(back_populates="ielts_sections")
    stimulus_asset: Mapped[Optional["MediaAsset"]] = relationship()
    questions: Mapped[list["IeltsQuestion"]] = relationship(
        back_populates="section",
        cascade="all, delete-orphan",
        order_by="IeltsQuestion.order_index",
    )


class IeltsQuestion(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "ielts_questions"
    __table_args__ = (Index("ix_ielts_questions_section_order", "section_id", "order_index"),)

    section_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("ielts_sections.id", ondelete="CASCADE"),
        nullable=False,
    )
    question_type: Mapped[IeltsQuestionType] = mapped_column(
        pg_enum(IeltsQuestionType, "ielts_question_type"),
        nullable=False,
    )
    prompt: Mapped[str] = mapped_column(Text, nullable=False)
    options_json: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, nullable=False)
    correct_answer_json: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB, nullable=True)
    points: Mapped[Decimal] = mapped_column(Numeric(6, 2), default=Decimal("1.00"), nullable=False)
    order_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    section: Mapped["IeltsSection"] = relationship(back_populates="questions")
