"""Per-source opt-in scheduling and bounded daily reconciliation evidence."""

import sqlalchemy as sa

from alembic import op

revision = "0078"
down_revision = "0077"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("sync_tasks", sa.Column("reconciliation", sa.JSON()))
    op.create_index(
        "ix_sync_source_purpose_time", "sync_tasks", ["source", "purpose", "created_at"]
    )
    op.create_index(
        "ix_order_source_operator_end", "charging_orders", ["source", "operator_id", "ended_at"]
    )
    op.create_table(
        "sync_schedules",
        sa.Column(
            "operator_id",
            sa.Integer,
            sa.ForeignKey("operators.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("source", sa.String(50), nullable=False),
        sa.Column("inventory_minutes", sa.Integer, nullable=False),
        sa.Column("status_minutes", sa.Integer, nullable=False),
        sa.Column("inventory_due", sa.DateTime(timezone=True)),
        sa.Column("status_due", sa.DateTime(timezone=True)),
        sa.Column("order_day", sa.Date),
        sa.CheckConstraint("inventory_minutes = 0 OR inventory_minutes BETWEEN 5 AND 1440"),
        sa.CheckConstraint("status_minutes BETWEEN 0 AND 1440"),
    )


def downgrade():
    # An old worker would interpret a status job as an inventory pull.
    if op.get_bind().scalar(
        sa.text(
            "SELECT EXISTS (SELECT FROM sync_tasks WHERE (purpose = 'status' OR "
            "pull_trigger = 'scheduled') AND status IN ('pending','retry','running'))"
        )
    ):
        raise RuntimeError("Drain scheduled and status tasks before downgrading")
    op.drop_table("sync_schedules")
    op.drop_index("ix_order_source_operator_end", table_name="charging_orders")
    op.drop_index("ix_sync_source_purpose_time", table_name="sync_tasks")
    op.drop_column("sync_tasks", "reconciliation")
