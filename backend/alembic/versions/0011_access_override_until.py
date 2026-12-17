"""Add access_override_until column to group_enrollments

Revision ID: 0011_access_override_until
Revises: 0010_center_features
Create Date: 2026-12-17
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0011_access_override_until"
down_revision: Union[str, None] = "0010_center_features"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    cols = {c["name"] for c in sa.inspect(bind).get_columns("group_enrollments")}
    if "access_override_until" not in cols:
        op.add_column(
            "group_enrollments",
            sa.Column("access_override_until", sa.DateTime(timezone=True), nullable=True),
        )


def downgrade() -> None:
    op.drop_column("group_enrollments", "access_override_until")
