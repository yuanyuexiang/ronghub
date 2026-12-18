"""Keep each outbound station request with its owning task and worker attempt."""

import sqlalchemy as sa

from alembic import op

revision = "0076"
down_revision = "0075"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("sync_tasks", sa.Column("pull_trigger", sa.String(20)))
    op.create_index(
        "ix_pull_tasks_operator_time", "sync_tasks", ["operator_id", "created_at", "id"]
    )
    op.create_table(
        "charging_pull_logs",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "task_id",
            sa.Integer(),
            sa.ForeignKey("sync_tasks.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("attempt", sa.Integer(), nullable=False),
        sa.Column("sequence", sa.Integer(), nullable=False),
        sa.Column("method", sa.String(40), nullable=False),
        sa.Column("page", sa.Integer()),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=False, index=True),
        sa.Column("duration_ms", sa.Integer(), nullable=False),
        sa.Column("http_status", sa.Integer()),
        sa.Column("error", sa.String(300)),
        sa.Column("sealed_log", sa.Text()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False, index=True),
        sa.UniqueConstraint("task_id", "attempt", "sequence", name="uq_pull_call"),
    )


def downgrade():
    op.drop_table("charging_pull_logs")
    op.drop_index("ix_pull_tasks_operator_time", table_name="sync_tasks")
    op.drop_column("sync_tasks", "pull_trigger")
