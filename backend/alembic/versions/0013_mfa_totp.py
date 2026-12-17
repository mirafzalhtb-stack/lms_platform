"""Add TOTP MFA columns to users and create mfa_backup_codes and mfa_challenges tables

Revision ID: 0013_mfa_totp
Revises: 0012_audit_logs
Create Date: 2026-12-17
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0013_mfa_totp"
down_revision: Union[str, None] = "0012_audit_logs"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    user_cols = {c["name"] for c in inspector.get_columns("users")}
    tables = set(inspector.get_table_names())

    if "mfa_enabled" not in user_cols:
        op.add_column(
            "users",
            sa.Column("mfa_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        )
    if "mfa_secret_encrypted" not in user_cols:
        op.add_column(
            "users",
            sa.Column("mfa_secret_encrypted", sa.Text(), nullable=True),
        )
    if "mfa_last_used_step" not in user_cols:
        op.add_column(
            "users",
            sa.Column("mfa_last_used_step", sa.BigInteger(), nullable=True),
        )

    if "mfa_backup_codes" not in tables:
        op.create_table(
            "mfa_backup_codes",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column(
                "user_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("code_hash", sa.String(255), nullable=False),
            sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("now()"),
            ),
        )
        op.create_index("ix_mfa_backup_codes_user_id", "mfa_backup_codes", ["user_id"])

    if "mfa_challenges" not in tables:
        op.create_table(
            "mfa_challenges",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column(
                "user_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("failed_attempts", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("now()"),
            ),
        )
        op.create_index("ix_mfa_challenges_user_expires", "mfa_challenges", ["user_id", "expires_at"])


def downgrade() -> None:
    op.drop_table("mfa_challenges")
    op.drop_table("mfa_backup_codes")
    op.drop_column("users", "mfa_last_used_step")
    op.drop_column("users", "mfa_secret_encrypted")
    op.drop_column("users", "mfa_enabled")
