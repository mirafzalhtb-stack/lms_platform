"""Add attendance_records table

Revision ID: 0004_attendance
Revises: 0003_courses_and_modules
Create Date: 2026-12-15
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0004_attendance"
down_revision: Union[str, None] = "0003_courses_and_modules"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    op.execute(
        "DO $$ BEGIN CREATE TYPE attendance_status AS ENUM ('present', 'late', 'excused', 'absent'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;"
    )
    status_enum = postgresql.ENUM("present", "late", "excused", "absent", name="attendance_status", create_type=False)

    inspector = sa.inspect(bind)
    if "attendance_records" not in set(inspector.get_table_names()):
        op.create_table(
            "attendance_records",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column("group_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("study_groups.id", ondelete="CASCADE"), nullable=False),
            sa.Column("student_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("session_date", sa.Date(), nullable=False),
            sa.Column("status", status_enum, nullable=False, server_default="present"),
            sa.Column("note", sa.String(255), nullable=True),
            sa.Column("marked_by_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.UniqueConstraint("group_id", "student_id", "session_date", name="uq_attendance_group_student_date"),
        )
        op.create_index("ix_attendance_group_date", "attendance_records", ["group_id", "session_date"])
        op.create_index("ix_attendance_student_date", "attendance_records", ["student_id", "session_date"])


def downgrade() -> None:
    op.drop_table("attendance_records")
