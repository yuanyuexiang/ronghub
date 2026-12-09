"""Persist inbound charging channels, approved bindings and reception receipts."""

import sqlalchemy as sa

from alembic import op

revision = "0070"
down_revision = "0069"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("sync_tasks", sa.Column("query_day", sa.Date()))
    op.add_column("connectors", sa.Column("source_observed_at", sa.DateTime(timezone=True)))
    op.add_column("stations", sa.Column("source_station_push_at", sa.DateTime(timezone=True)))
    op.create_table(
        "charging_push_channels",
        sa.Column("operator_id", sa.Integer, sa.ForeignKey("operators.id"), primary_key=True),
        sa.Column("sender_id", sa.String(9), nullable=False, unique=True),
        sa.Column("upstream_operator_id", sa.String(9), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("version", sa.Integer, nullable=False),
        sa.Column("methods", sa.JSON, nullable=False),
        sa.Column("districts", sa.JSON, nullable=False),
        sa.Column("source", sa.String(50)),
        sa.Column("contact_name", sa.String(80), nullable=False),
        sa.Column("contact_phone", sa.String(80), nullable=False),
        sa.Column("note", sa.String(300)),
        sa.Column("test_credentials", sa.Text),
        sa.Column("active_credentials", sa.Text),
        sa.Column("credentials_changed_at", sa.DateTime(timezone=True)),
        sa.Column("activated_at", sa.DateTime(timezone=True)),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "charging_push_receipts",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "operator_id",
            sa.Integer,
            sa.ForeignKey("charging_push_channels.operator_id"),
            nullable=False,
        ),
        sa.Column("config_version", sa.Integer, nullable=False),
        sa.Column("source", sa.String(50), nullable=False),
        sa.Column("method", sa.String(40), nullable=False),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("is_test", sa.Boolean, nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("payload", sa.JSON),
        sa.Column("attempts", sa.Integer, nullable=False),
        sa.Column("result", sa.JSON),
        sa.Column("error", sa.String(240)),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("source_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("available_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("processed_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("operator_id", "fingerprint", name="uq_charging_push_fingerprint"),
    )
    op.create_index(
        "ix_charging_push_work", "charging_push_receipts", ["status", "available_at", "id"]
    )
    op.create_index(
        "ix_charging_push_owner_time",
        "charging_push_receipts",
        ["operator_id", "received_at", "id"],
    )


def downgrade():
    op.drop_table("charging_push_receipts")
    op.drop_table("charging_push_channels")
    op.drop_column("connectors", "source_observed_at")
    op.drop_column("stations", "source_station_push_at")
    op.drop_column("sync_tasks", "query_day")
