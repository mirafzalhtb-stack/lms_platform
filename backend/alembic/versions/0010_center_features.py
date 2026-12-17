"""Add student_requests, announcements, announcement_reads, and assignment_templates tables

Revision ID: 0010_center_features
Revises: 0009_attendance_activity_score
Create Date: 2026-12-17
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0010_center_features"
down_revision: Union[str, None] = "0009_attendance_activity_score"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    existing = set(sa.inspect(bind).get_table_names())

    if "student_requests" not in existing:
        op.create_table(
            "student_requests",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column(
                "student_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "group_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("study_groups.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("request_type", sa.String(40), nullable=False),
            sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
            sa.Column("title", sa.String(200), nullable=False),
            sa.Column("details", sa.Text(), nullable=False),
            sa.Column("desired_date", sa.Date(), nullable=True),
            sa.Column("extra_days", sa.Integer(), nullable=True),
            sa.Column(
                "reviewed_by_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("review_note", sa.Text(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        )
        op.create_index("ix_student_requests_student_status", "student_requests", ["student_id", "status"])
        op.create_index("ix_student_requests_status_created", "student_requests", ["status", "created_at"])

    if "announcements" not in existing:
        op.create_table(
            "announcements",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column("title", sa.String(200), nullable=False),
            sa.Column("body", sa.Text(), nullable=False),
            sa.Column("priority", sa.String(20), nullable=False, server_default="normal"),
            sa.Column("target_scope", sa.String(20), nullable=False, server_default="all"),
            sa.Column(
                "target_group_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("study_groups.id", ondelete="CASCADE"),
                nullable=True,
            ),
            sa.Column(
                "created_by_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        )
        op.create_index("ix_announcements_scope_created", "announcements", ["target_scope", "created_at"])
        op.create_index("ix_announcements_group", "announcements", ["target_group_id"])

    if "announcement_reads" not in existing:
        op.create_table(
            "announcement_reads",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column(
                "announcement_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("announcements.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "user_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("read_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
            sa.UniqueConstraint("announcement_id", "user_id", name="uq_announcement_read_user"),
        )
        op.create_index("ix_announcement_reads_user", "announcement_reads", ["user_id"])

    if "assignment_templates" not in existing:
        assignment_type_enum = postgresql.ENUM(
            "file_upload",
            "python",
            "ielts",
            name="assignment_type",
            create_type=False,
        )
        op.create_table(
            "assignment_templates",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column(
                "created_by_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("is_shared", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("subject", sa.String(120), nullable=True),
            sa.Column("title", sa.String(220), nullable=False),
            sa.Column("instructions", sa.Text(), nullable=True),
            sa.Column("assignment_type", assignment_type_enum, nullable=False),
            sa.Column("max_score", sa.Numeric(6, 2), nullable=False, server_default="100.00"),
            sa.Column("settings_json", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
            sa.Column("python_config_json", postgresql.JSONB(), nullable=True),
            sa.Column("ielts_sections_json", postgresql.JSONB(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        )
        op.create_index(
            "ix_assignment_templates_type_created",
            "assignment_templates",
            ["assignment_type", "created_at"],
        )


def downgrade() -> None:
    op.drop_table("assignment_templates")
    op.drop_table("announcement_reads")
    op.drop_table("announcements")
    op.drop_table("student_requests")
