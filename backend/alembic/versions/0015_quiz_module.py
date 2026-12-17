"""Add quiz assignment type, quiz_questions bank, and quiz_attempts tables."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0015_quiz_module"
down_revision = "0014_finance_billing"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Add 'quiz' to PostgreSQL enum assignment_type safely
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1
                FROM pg_enum e
                JOIN pg_type t ON e.enumtypid = t.oid
                WHERE t.typname = 'assignment_type' AND e.enumlabel = 'quiz'
            ) THEN
                ALTER TYPE assignment_type ADD VALUE 'quiz';
            END IF;
        END$$;
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS quiz_questions (
            id UUID PRIMARY KEY,
            owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
            subject VARCHAR(120) NOT NULL DEFAULT 'General',
            topic VARCHAR(160) NOT NULL DEFAULT '',
            difficulty VARCHAR(20) NOT NULL DEFAULT 'medium',
            question_type VARCHAR(30) NOT NULL,
            text TEXT NOT NULL,
            options_json JSONB NOT NULL DEFAULT '[]'::jsonb,
            correct_answer_json JSONB NOT NULL DEFAULT '{}'::jsonb,
            points NUMERIC(6, 2) NOT NULL DEFAULT 1.00,
            explanation TEXT,
            is_shared BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute("CREATE INDEX IF NOT EXISTS ix_quiz_questions_owner_id ON quiz_questions (owner_id)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_quiz_questions_question_type ON quiz_questions (question_type)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_quiz_questions_owner_shared ON quiz_questions (owner_id, is_shared)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_quiz_questions_filter ON quiz_questions (subject, topic, difficulty)")

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS quiz_attempts (
            id UUID PRIMARY KEY,
            assignment_id UUID NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
            submission_id UUID NOT NULL UNIQUE REFERENCES submissions(id) ON DELETE CASCADE,
            student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            attempt_number INTEGER NOT NULL DEFAULT 1,
            status VARCHAR(20) NOT NULL DEFAULT 'in_progress',
            started_at TIMESTAMPTZ NOT NULL,
            deadline_at TIMESTAMPTZ,
            submitted_at TIMESTAMPTZ,
            auto_submitted BOOLEAN NOT NULL DEFAULT FALSE,
            tab_switch_count INTEGER NOT NULL DEFAULT 0,
            question_order_json JSONB NOT NULL DEFAULT '[]'::jsonb,
            answers_json JSONB NOT NULL DEFAULT '{}'::jsonb,
            grading_details_json JSONB NOT NULL DEFAULT '[]'::jsonb,
            raw_score NUMERIC(8, 2) NOT NULL DEFAULT 0.00,
            raw_max_score NUMERIC(8, 2) NOT NULL DEFAULT 0.00,
            scaled_score NUMERIC(6, 2) NOT NULL DEFAULT 0.00,
            percentage NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
            passed BOOLEAN NOT NULL DEFAULT FALSE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_quiz_attempts_assignment_student ON quiz_attempts (assignment_id, student_id)"
    )
    op.execute("CREATE INDEX IF NOT EXISTS ix_quiz_attempts_status ON quiz_attempts (status)")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS quiz_attempts")
    op.execute("DROP TABLE IF EXISTS quiz_questions")
