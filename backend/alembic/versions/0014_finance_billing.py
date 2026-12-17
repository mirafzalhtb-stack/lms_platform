"""Add monthly_fee to study_groups and billing fields to group_enrollments

Revision ID: 0014_finance_billing
Revises: 0013_mfa_totp
Create Date: 2026-12-17
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0014_finance_billing"
down_revision: Union[str, None] = "0013_mfa_totp"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    group_cols = {c["name"] for c in inspector.get_columns("study_groups")}
    if "monthly_fee" not in group_cols:
        op.add_column("study_groups", sa.Column("monthly_fee", sa.Numeric(12, 2), nullable=True))

    en_cols = {c["name"] for c in inspector.get_columns("group_enrollments")}
    if "custom_monthly_fee" not in en_cols:
        op.add_column(
            "group_enrollments",
            sa.Column("custom_monthly_fee", sa.Numeric(12, 2), nullable=True),
        )
    if "discount_percent" not in en_cols:
        op.add_column(
            "group_enrollments",
            sa.Column("discount_percent", sa.Integer(), nullable=False, server_default="0"),
        )
    if "billing_start_month" not in en_cols:
        op.add_column(
            "group_enrollments",
            sa.Column("billing_start_month", sa.String(7), nullable=True),
        )
    if "billing_end_month" not in en_cols:
        op.add_column(
            "group_enrollments",
            sa.Column("billing_end_month", sa.String(7), nullable=True),
        )

    # Backfill billing_start_month from enrolled_at for existing enrollments
    op.execute(
        """
        UPDATE group_enrollments
        SET billing_start_month = to_char(enrolled_at AT TIME ZONE 'UTC', 'YYYY-MM')
        WHERE billing_start_month IS NULL AND enrolled_at IS NOT NULL;
        """
    )


def downgrade() -> None:
    op.drop_column("group_enrollments", "billing_end_month")
    op.drop_column("group_enrollments", "billing_start_month")
    op.drop_column("group_enrollments", "discount_percent")
    op.drop_column("group_enrollments", "custom_monthly_fee")
    op.drop_column("study_groups", "monthly_fee")
