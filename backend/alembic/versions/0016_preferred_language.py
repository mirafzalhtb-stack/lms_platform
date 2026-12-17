"""Add preferred_language column to users table."""

from alembic import op

revision = "0016_preferred_language"
down_revision = "0015_quiz_module"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS preferred_language VARCHAR(5) NOT NULL DEFAULT 'uz'"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE users DROP COLUMN IF EXISTS preferred_language")
