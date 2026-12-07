"""Reserve login names for pending staff applications."""

import sqlalchemy as sa

from alembic import op

revision = "0065"
down_revision = "0064"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        WITH candidates AS (
            SELECT id, btrim(applicant_name) AS username,
                   count(*) OVER (PARTITION BY lower(btrim(applicant_name))) AS matches
            FROM staff_applications
            WHERE status = 'pending' AND username IS NULL
              AND btrim(applicant_name) ~ '^[A-Za-z0-9_.-]{3,100}$'
        )
        UPDATE staff_applications AS application
        SET username = candidate.username
        FROM candidates AS candidate
        WHERE application.id = candidate.id AND candidate.matches = 1
          AND NOT EXISTS (
              SELECT 1 FROM users WHERE lower(users.username) = lower(candidate.username)
          )
    """)
    op.create_index(
        "uq_staff_pending_username",
        "staff_applications",
        [sa.text("lower(username)")],
        unique=True,
        postgresql_where=sa.text("status = 'pending'"),
    )


def downgrade():
    op.drop_index("uq_staff_pending_username", table_name="staff_applications")
