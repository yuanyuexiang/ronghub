"""Remember the requested override and the station query used across retries."""

import sqlalchemy as sa

from alembic import op

revision = "0077"
down_revision = "0076"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "sync_tasks",
        sa.Column("force_full", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("sync_tasks", sa.Column("pull_mode", sa.String(12)))
    op.add_column("sync_tasks", sa.Column("query_since", sa.DateTime(timezone=True)))
    op.add_column("sync_tasks", sa.Column("ledger_stations", sa.Integer()))


def downgrade():
    for column in ("ledger_stations", "query_since", "pull_mode", "force_full"):
        op.drop_column("sync_tasks", column)
