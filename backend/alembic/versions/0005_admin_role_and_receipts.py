"""Add admin role, payment_submissions receipts table, and payment instructions/webhook fields

Revision ID: 0005_admin_role_and_receipts
Revises: 0004_attendance
Create Date: 2026-12-15
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0005_admin_role_and_receipts"
down_revision: Union[str, None] = "0004_attendance"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()

    # PostgreSQL allows ADD VALUE IF NOT EXISTS inside transactions in PG 12+
    op.execute("ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'admin';")
    op.execute("ALTER TYPE payment_source ADD VALUE IF NOT EXISTS 'receipt';")
    op.execute("ALTER TYPE payment_source ADD VALUE IF NOT EXISTS 'webhook';")
    op.execute(
        "DO $$ BEGIN CREATE TYPE receipt_review_status AS ENUM ('pending', 'approved', 'rejected'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;"
    )

    op.execute("ALTER TABLE payment_settings ADD COLUMN IF NOT EXISTS payment_instructions TEXT;")
    op.execute("ALTER TABLE payment_settings ADD COLUMN IF NOT EXISTS payment_link VARCHAR(500);")
    op.execute("ALTER TABLE payment_settings ADD COLUMN IF NOT EXISTS webhook_secret VARCHAR(128);")

    review_enum = postgresql.ENUM(
        "pending", "approved", "rejected", name="receipt_review_status", create_type=False
    )
    inspector = sa.inspect(bind)
    if "payment_submissions" not in set(inspector.get_table_names()):
        op.create_table(
            "payment_submissions",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column("student_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("group_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("study_groups.id", ondelete="SET NULL"), nullable=True),
            sa.Column("billing_month", sa.String(7), nullable=False),
            sa.Column("amount", sa.Numeric(12, 2), nullable=False),
            sa.Column("payment_method", sa.String(60), nullable=False, server_default="card_transfer"),
            sa.Column("reference_id", sa.String(120), nullable=True),
            sa.Column("student_note", sa.Text(), nullable=True),
            sa.Column("receipt_asset_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("media_assets.id", ondelete="SET NULL"), nullable=True),
            sa.Column("review_status", review_enum, nullable=False, server_default="pending"),
            sa.Column("review_note", sa.Text(), nullable=True),
            sa.Column("reviewed_by_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )
        op.create_index("ix_payment_submissions_status_created", "payment_submissions", ["review_status", "created_at"])
        op.create_index("ix_payment_submissions_student_month", "payment_submissions", ["student_id", "billing_month"])


def downgrade() -> None:
    op.drop_table("payment_submissions")
    op.drop_column("payment_settings", "webhook_secret")
    op.drop_column("payment_settings", "payment_link")
    op.drop_column("payment_settings", "payment_instructions")
