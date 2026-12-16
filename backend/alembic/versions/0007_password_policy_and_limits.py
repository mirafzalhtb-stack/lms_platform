"""Add must_change_password, initial_password_expires_at, phone on users and login_attempts table

Revision ID: 0007_password_policy_and_limits
Revises: 0006_crm_auto_sync
Create Date: 2026-12-16
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0007_password_policy_and_limits"
down_revision: Union[str, None] = "0006_crm_auto_sync"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    op.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(40);")
    op.execute(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;"
    )
    op.execute(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS initial_password_expires_at TIMESTAMPTZ;"
    )
    # Require password change for all existing non-admin users (teachers & students)
    op.execute(
        "UPDATE users SET must_change_password = true "
        "WHERE role NOT IN ('super_admin', 'admin');"
    )

    inspector = sa.inspect(bind)
    if "login_attempts" not in set(inspector.get_table_names()):
        op.create_table(
            "login_attempts",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column("login_identifier", sa.String(255), nullable=False),
            sa.Column("ip_address", sa.String(64), nullable=False),
            sa.Column("succeeded", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("attempted_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_login_attempts_login_time", "login_attempts", ["login_identifier", "attempted_at"])
        op.create_index("ix_login_attempts_ip_time", "login_attempts", ["ip_address", "attempted_at"])


def downgrade() -> None:
    op.drop_table("login_attempts")
    op.drop_column("users", "initial_password_expires_at")
    op.drop_column("users", "must_change_password")
    op.drop_column("users", "phone")
