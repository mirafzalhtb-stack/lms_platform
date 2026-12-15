"""Add schedule_entries, payment_settings, student_payments and enrollment access_override

Revision ID: 0002_schedule_and_payments
Revises: 0001_initial_schema
Create Date: 2026-12-15
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0002_schedule_and_payments"
down_revision: Union[str, None] = "0001_initial_schema"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()

    access_override_enum = postgresql.ENUM("auto", "force_unlock", "force_lock", name="access_override", create_type=False)
    payment_status_enum = postgresql.ENUM("paid", "unpaid", "partial", "exempt", name="payment_status", create_type=False)
    payment_source_enum = postgresql.ENUM("manual", "google_sheets", name="payment_source", create_type=False)

    op.execute(
        "DO $$ BEGIN CREATE TYPE access_override AS ENUM ('auto', 'force_unlock', 'force_lock'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;"
    )
    op.execute(
        "DO $$ BEGIN CREATE TYPE payment_status AS ENUM ('paid', 'unpaid', 'partial', 'exempt'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;"
    )
    op.execute(
        "DO $$ BEGIN CREATE TYPE payment_source AS ENUM ('manual', 'google_sheets'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;"
    )

    op.execute(
        "ALTER TABLE group_enrollments ADD COLUMN IF NOT EXISTS access_override access_override NOT NULL DEFAULT 'auto';"
    )

    inspector = sa.inspect(bind)
    existing_tables = set(inspector.get_table_names())

    if "schedule_entries" not in existing_tables:
        op.create_table(
            "schedule_entries",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column("group_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("study_groups.id", ondelete="CASCADE"), nullable=False),
            sa.Column("teacher_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("day_of_week", sa.Integer(), nullable=False),
            sa.Column("start_time", sa.Time(), nullable=False),
            sa.Column("end_time", sa.Time(), nullable=False),
            sa.Column("room_or_link", sa.String(200), nullable=True),
            sa.Column("note", sa.String(255), nullable=True),
            sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.CheckConstraint("day_of_week >= 0 AND day_of_week <= 6", name="ck_schedule_day_range"),
            sa.CheckConstraint("end_time > start_time", name="ck_schedule_time_order"),
        )
        op.create_index("ix_schedule_group_day", "schedule_entries", ["group_id", "day_of_week", "start_time"])

    if "payment_settings" not in existing_tables:
        op.create_table(
            "payment_settings",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("default_due_day", sa.Integer(), nullable=False, server_default="15"),
            sa.Column("auto_block_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("google_sheet_url", sa.Text(), nullable=True),
            sa.Column("email_column", sa.String(80), nullable=False, server_default="email"),
            sa.Column("status_column", sa.String(80), nullable=False, server_default="status"),
            sa.Column("month_column", sa.String(80), nullable=False, server_default="month"),
            sa.Column("amount_column", sa.String(80), nullable=False, server_default="amount"),
            sa.Column("group_code_column", sa.String(80), nullable=False, server_default="group_code"),
            sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("last_sync_summary", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.CheckConstraint("default_due_day >= 1 AND default_due_day <= 28", name="ck_payment_due_day_range"),
        )

    if "student_payments" not in existing_tables:
        op.create_table(
            "student_payments",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column("student_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("group_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("study_groups.id", ondelete="CASCADE"), nullable=True),
            sa.Column("billing_month", sa.String(7), nullable=False),
            sa.Column("status", payment_status_enum, nullable=False, server_default="unpaid"),
            sa.Column("amount_paid", sa.Numeric(12, 2), nullable=True),
            sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("source", payment_source_enum, nullable=False, server_default="manual"),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.Column("updated_by_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )
        op.create_index("ix_student_payments_lookup", "student_payments", ["student_id", "billing_month", "group_id"])


def downgrade() -> None:
    op.drop_table("student_payments")
    op.drop_table("payment_settings")
    op.drop_table("schedule_entries")
    op.drop_column("group_enrollments", "access_override")
