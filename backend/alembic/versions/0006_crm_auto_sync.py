"""Add CRM Google Sheets auto-sync settings columns to payment_settings

Revision ID: 0006_crm_auto_sync
Revises: 0005_admin_role_and_receipts
Create Date: 2026-12-15
"""
from typing import Sequence, Union

from alembic import op

revision: str = "0006_crm_auto_sync"
down_revision: Union[str, None] = "0005_admin_role_and_receipts"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE payment_settings ADD COLUMN IF NOT EXISTS auto_sync_enabled BOOLEAN NOT NULL DEFAULT false;"
    )
    op.execute(
        "ALTER TABLE payment_settings ADD COLUMN IF NOT EXISTS auto_sync_interval_minutes INTEGER NOT NULL DEFAULT 5;"
    )
    op.execute(
        "ALTER TABLE payment_settings ADD COLUMN IF NOT EXISTS last_sync_error TEXT;"
    )


def downgrade() -> None:
    op.drop_column("payment_settings", "last_sync_error")
    op.drop_column("payment_settings", "auto_sync_interval_minutes")
    op.drop_column("payment_settings", "auto_sync_enabled")
