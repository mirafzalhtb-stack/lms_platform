from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Any, Optional

from sqlalchemy import (
    Boolean,
    CheckConstraint,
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
from app.models.enums import PaymentSource, PaymentStatus, ReceiptReviewStatus

if TYPE_CHECKING:
    from app.models.group import StudyGroup
    from app.models.lesson import MediaAsset
    from app.models.user import User


class PaymentSettings(TimestampMixin, Base):
    """Singleton platform payment & Google Sheets synchronization settings (id=1)."""

    __tablename__ = "payment_settings"
    __table_args__ = (
        CheckConstraint("default_due_day >= 1 AND default_due_day <= 28", name="ck_payment_due_day_range"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    default_due_day: Mapped[int] = mapped_column(Integer, default=15, nullable=False)
    auto_block_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    google_sheet_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    email_column: Mapped[str] = mapped_column(String(80), default="email", nullable=False)
    status_column: Mapped[str] = mapped_column(String(80), default="status", nullable=False)
    month_column: Mapped[str] = mapped_column(String(80), default="month", nullable=False)
    amount_column: Mapped[str] = mapped_column(String(80), default="amount", nullable=False)
    group_code_column: Mapped[str] = mapped_column(String(80), default="group_code", nullable=False)
    last_synced_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    last_sync_summary: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, nullable=False)
    # Payment details shown to students (card number, Click/Payme link, center contact)
    payment_instructions: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    payment_link: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    webhook_secret: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    auto_sync_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", nullable=False)
    auto_sync_interval_minutes: Mapped[int] = mapped_column(Integer, default=5, server_default="5", nullable=False)
    last_sync_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)


class StudentPayment(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Monthly tuition payment status per student (optionally scoped to a specific study group)."""

    __tablename__ = "student_payments"
    __table_args__ = (
        Index("ix_student_payments_lookup", "student_id", "billing_month", "group_id"),
    )

    student_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    group_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("study_groups.id", ondelete="CASCADE"),
        nullable=True,
    )
    billing_month: Mapped[str] = mapped_column(String(7), nullable=False)  # YYYY-MM
    status: Mapped[PaymentStatus] = mapped_column(
        pg_enum(PaymentStatus, "payment_status"),
        default=PaymentStatus.UNPAID,
        nullable=False,
    )
    amount_paid: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    paid_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    source: Mapped[PaymentSource] = mapped_column(
        pg_enum(PaymentSource, "payment_source"),
        default=PaymentSource.MANUAL,
        nullable=False,
    )
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    updated_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )

    student: Mapped["User"] = relationship(foreign_keys=[student_id])
    group: Mapped[Optional["StudyGroup"]] = relationship()


class PaymentSubmission(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Student-submitted payment proof / receipt waiting for Admin or Super Admin approval."""

    __tablename__ = "payment_submissions"
    __table_args__ = (
        Index("ix_payment_submissions_status_created", "review_status", "created_at"),
        Index("ix_payment_submissions_student_month", "student_id", "billing_month"),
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
    billing_month: Mapped[str] = mapped_column(String(7), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    payment_method: Mapped[str] = mapped_column(String(60), default="card_transfer", nullable=False)
    reference_id: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    student_note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    receipt_asset_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("media_assets.id", ondelete="SET NULL"),
        nullable=True,
    )

    review_status: Mapped[ReceiptReviewStatus] = mapped_column(
        pg_enum(ReceiptReviewStatus, "receipt_review_status"),
        default=ReceiptReviewStatus.PENDING,
        nullable=False,
    )
    review_note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    reviewed_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    reviewed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    student: Mapped["User"] = relationship(foreign_keys=[student_id])
    group: Mapped[Optional["StudyGroup"]] = relationship()
    receipt_asset: Mapped[Optional["MediaAsset"]] = relationship()
