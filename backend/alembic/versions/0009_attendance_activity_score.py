"""Add activity_score column to attendance_records for student class participation tracking

Revision ID: 0009_attendance_activity_score
Revises: 0008_group_lesson_progress
Create Date: 2026-12-16
"""
from typing import Sequence, Union

from alembic import op

revision: str = "0009_attendance_activity_score"
down_revision: Union[str, None] = "0008_group_lesson_progress"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS activity_score INTEGER;"
    )


def downgrade() -> None:
    op.drop_column("attendance_records", "activity_score")
