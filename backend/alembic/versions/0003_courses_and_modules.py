"""Add courses, course_modules, group_lesson_customizations and link groups/lessons/materials

Revision ID: 0003_courses_and_modules
Revises: 0002_schedule_and_payments
Create Date: 2026-12-15
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0003_courses_and_modules"
down_revision: Union[str, None] = "0002_schedule_and_payments"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing_tables = set(inspector.get_table_names())

    if "courses" not in existing_tables:
        op.create_table(
            "courses",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column("title", sa.String(200), nullable=False),
            sa.Column("code", sa.String(32), unique=True, nullable=False),
            sa.Column("description", sa.Text(), nullable=True),
            sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("created_by_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )
        op.create_index("ix_courses_code", "courses", ["code"], unique=True)

    if "course_modules" not in existing_tables:
        op.create_table(
            "course_modules",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column("course_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("courses.id", ondelete="CASCADE"), nullable=False),
            sa.Column("title", sa.String(200), nullable=False),
            sa.Column("level_code", sa.String(32), nullable=True),
            sa.Column("description", sa.Text(), nullable=True),
            sa.Column("order_index", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )
        op.create_index("ix_course_modules_course_order", "course_modules", ["course_id", "order_index"])

    op.execute(
        "ALTER TABLE study_groups ADD COLUMN IF NOT EXISTS course_module_id UUID REFERENCES course_modules(id) ON DELETE SET NULL;"
    )
    op.execute("ALTER TABLE lessons ALTER COLUMN group_id DROP NOT NULL;")
    op.execute(
        "ALTER TABLE lessons ADD COLUMN IF NOT EXISTS course_module_id UUID REFERENCES course_modules(id) ON DELETE CASCADE;"
    )
    op.execute(
        "ALTER TABLE lesson_materials ADD COLUMN IF NOT EXISTS override_group_id UUID REFERENCES study_groups(id) ON DELETE CASCADE;"
    )

    if "group_lesson_customizations" not in existing_tables:
        op.create_table(
            "group_lesson_customizations",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column("group_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("study_groups.id", ondelete="CASCADE"), nullable=False),
            sa.Column("shared_lesson_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("lessons.id", ondelete="CASCADE"), nullable=False),
            sa.Column("is_hidden", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("custom_title", sa.String(220), nullable=True),
            sa.Column("custom_notes", sa.Text(), nullable=True),
            sa.Column("updated_by_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.UniqueConstraint("group_id", "shared_lesson_id", name="uq_group_shared_lesson_custom"),
        )


def downgrade() -> None:
    op.drop_table("group_lesson_customizations")
    op.drop_column("lesson_materials", "override_group_id")
    op.drop_column("lessons", "course_module_id")
    op.drop_column("study_groups", "course_module_id")
    op.drop_table("course_modules")
    op.drop_table("courses")
