"""Add partial unique index enforcing at most one open quiz attempt per student."""

from alembic import op

revision = "0017_quiz_open_attempt_idx"
down_revision = "0016_preferred_language"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_quiz_attempts_one_open
        ON quiz_attempts (assignment_id, student_id)
        WHERE status = 'in_progress'
        """
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS uq_quiz_attempts_one_open")
