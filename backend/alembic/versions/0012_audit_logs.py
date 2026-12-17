"""Add immutable audit_logs table and DB mutation-prevention trigger

Revision ID: 0012_audit_logs
Revises: 0011_access_override_until
Create Date: 2026-12-17
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0012_audit_logs"
down_revision: Union[str, None] = "0011_access_override_until"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    existing = set(sa.inspect(bind).get_table_names())

    if "audit_logs" not in existing:
        op.create_table(
            "audit_logs",
            sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("now()"),
            ),
            sa.Column(
                "actor_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("actor_name", sa.String(160), nullable=False, server_default="Tizim"),
            sa.Column("actor_role", sa.String(40), nullable=False, server_default="system"),
            sa.Column("action", sa.String(80), nullable=False),
            sa.Column("target_type", sa.String(64), nullable=False),
            sa.Column("target_id", sa.String(128), nullable=True),
            sa.Column("summary", sa.Text(), nullable=False),
            sa.Column(
                "changes",
                postgresql.JSONB(),
                nullable=False,
                server_default=sa.text("'{}'::jsonb"),
            ),
            sa.Column("ip_address", sa.String(64), nullable=True),
            sa.Column("user_agent", sa.String(300), nullable=True),
            sa.Column("request_id", sa.String(64), nullable=True),
        )
        op.create_index("ix_audit_logs_created_at", "audit_logs", ["created_at"])
        op.create_index("ix_audit_logs_actor_id", "audit_logs", ["actor_id"])
        op.create_index("ix_audit_logs_action", "audit_logs", ["action"])
        op.create_index("ix_audit_logs_target_type", "audit_logs", ["target_type"])

    # Enforce immutability at the database layer:
    #   - UPDATE is always rejected
    #   - DELETE is rejected unless the row is strictly older than 365 days (retention job)
    op.execute(
        """
        CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
        RETURNS trigger AS $$
        BEGIN
            IF TG_OP = 'UPDATE' THEN
                RAISE EXCEPTION 'audit_logs is immutable: UPDATE is not permitted';
            END IF;
            IF TG_OP = 'DELETE' THEN
                IF OLD.created_at >= (NOW() - INTERVAL '365 days') THEN
                    RAISE EXCEPTION 'audit_logs is immutable: DELETE is only allowed for rows older than 365 days';
                END IF;
                RETURN OLD;
            END IF;
            RETURN NULL;
        END;
        $$ LANGUAGE plpgsql;
        """
    )
    op.execute("DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;")
    op.execute(
        """
        CREATE TRIGGER trg_audit_logs_immutable
        BEFORE UPDATE OR DELETE ON audit_logs
        FOR EACH ROW
        EXECUTE FUNCTION prevent_audit_log_mutation();
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;")
    op.execute("DROP FUNCTION IF EXISTS prevent_audit_log_mutation();")
    op.drop_table("audit_logs")
