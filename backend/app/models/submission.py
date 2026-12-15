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
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin, pg_enum
from app.models.enums import PythonRuntime, SubmissionStatus

if TYPE_CHECKING:
    from app.models.assignment import Assignment, IeltsQuestion
    from app.models.lesson import MediaAsset


class Submission(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "submissions"
    __table_args__ = (
        UniqueConstraint("assignment_id", "student_id", "attempt_number", name="uq_submission_attempt"),
        Index("ix_submissions_assignment_status", "assignment_id", "status"),
        Index("ix_submissions_student", "student_id", "submitted_at"),
    )

    assignment_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("assignments.id", ondelete="CASCADE"),
        nullable=False,
    )
    student_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    attempt_number: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    status: Mapped[SubmissionStatus] = mapped_column(
        pg_enum(SubmissionStatus, "submission_status"),
        default=SubmissionStatus.DRAFT,
        nullable=False,
    )
    submitted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    score: Mapped[Optional[Decimal]] = mapped_column(Numeric(6, 2), nullable=True)
    teacher_feedback: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    graded_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    graded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    assignment: Mapped["Assignment"] = relationship(back_populates="submissions")
    files: Mapped[list["SubmissionFile"]] = relationship(
        back_populates="submission",
        cascade="all, delete-orphan",
    )
    python_submission: Mapped[Optional["PythonSubmission"]] = relationship(
        back_populates="submission",
        uselist=False,
        cascade="all, delete-orphan",
    )
    ielts_answers: Mapped[list["IeltsAnswer"]] = relationship(
        back_populates="submission",
        cascade="all, delete-orphan",
    )
    comments: Mapped[list["SubmissionComment"]] = relationship(
        back_populates="submission",
        cascade="all, delete-orphan",
        order_by="SubmissionComment.created_at",
    )


class SubmissionFile(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "submission_files"

    submission_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("submissions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    media_asset_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("media_assets.id", ondelete="RESTRICT"),
        nullable=False,
    )

    submission: Mapped["Submission"] = relationship(back_populates="files")
    media_asset: Mapped["MediaAsset"] = relationship()


class PythonSubmission(TimestampMixin, Base):
    __tablename__ = "python_submissions"

    submission_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("submissions.id", ondelete="CASCADE"),
        primary_key=True,
    )
    source_code: Mapped[str] = mapped_column(Text, nullable=False)
    stdout: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    stderr: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    exit_code: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    execution_runtime: Mapped[PythonRuntime] = mapped_column(
        pg_enum(PythonRuntime, "python_runtime"),
        default=PythonRuntime.PYODIDE,
        nullable=False,
    )
    execution_time_ms: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    test_results_json: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, default=list, nullable=False)

    submission: Mapped["Submission"] = relationship(back_populates="python_submission")


class IeltsAnswer(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "ielts_answers"
    __table_args__ = (
        UniqueConstraint("submission_id", "question_id", name="uq_ielts_submission_question"),
    )

    submission_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("submissions.id", ondelete="CASCADE"),
        nullable=False,
    )
    question_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("ielts_questions.id", ondelete="CASCADE"),
        nullable=False,
    )
    answer_json: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, nullable=False)
    word_count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    is_correct: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    awarded_points: Mapped[Optional[Decimal]] = mapped_column(Numeric(6, 2), nullable=True)
    teacher_note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    submission: Mapped["Submission"] = relationship(back_populates="ielts_answers")
    question: Mapped["IeltsQuestion"] = relationship()


class SubmissionComment(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "submission_comments"

    submission_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("submissions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    author_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    body: Mapped[str] = mapped_column(Text, nullable=False)

    submission: Mapped["Submission"] = relationship(back_populates="comments")
