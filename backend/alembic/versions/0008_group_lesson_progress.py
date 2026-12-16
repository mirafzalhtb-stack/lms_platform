"""Add group_lesson_progress table for per-group lesson unlock and completion tracking

Revision ID: 0008_group_lesson_progress
Revises: 0007_password_policy_and_limits
Create Date: 2026-12-16
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0008_group_lesson_progress"
down_revision: Union[str, None] = "0007_password_policy_and_limits"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "group_lesson_progress" not in set(inspector.get_table_names()):
        op.create_table(
            "group_lesson_progress",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column(
                "group_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("study_groups.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "lesson_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("lessons.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("is_unlocked", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("is_completed", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("unlocked_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column(
                "updated_by_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("now()"),
            ),
            sa.Column(
                "updated_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("now()"),
            ),
            sa.UniqueConstraint("group_id", "lesson_id", name="uq_group_lesson_progress"),
        )
        op.create_index("ix_group_lesson_progress_group", "group_lesson_progress", ["group_id"])


def downgrade() -> None:
    op.drop_index("ix_group_lesson_progress_group", table_name="group_lesson_progress")
    op.drop_table("group_lesson_progress")
