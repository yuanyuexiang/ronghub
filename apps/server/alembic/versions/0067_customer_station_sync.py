"""Retain the customer station inventory checkpoint with the task receipt."""

import sqlalchemy as sa

from alembic import op

revision = "0067"
down_revision = "0066"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("sync_tasks", sa.Column("source_cursor", sa.DateTime(timezone=True)))


def downgrade():
    op.drop_column("sync_tasks", "source_cursor")
