"""Operator submissions and regulator approval of charging interfaces."""

import sqlalchemy as sa

from alembic import op

revision = "0068"
down_revision = "0067"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "charging_interfaces",
        sa.Column("operator_id", sa.Integer, sa.ForeignKey("operators.id"), primary_key=True),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("version", sa.Integer, nullable=False),
        sa.Column("service_origin", sa.String(280), nullable=False),
        sa.Column("client_operator_id", sa.String(9), nullable=False),
        sa.Column("upstream_operator_id", sa.String(9), nullable=False),
        sa.Column("contact_name", sa.String(80), nullable=False),
        sa.Column("contact_phone", sa.String(80), nullable=False),
        sa.Column("sealed_config", sa.Text, nullable=False),
        sa.Column("approved_source", sa.String(50), unique=True),
        sa.Column("policy_hash", sa.String(64)),
        sa.Column("note", sa.String(300)),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("reviewed_at", sa.DateTime(timezone=True)),
    )
    op.add_column(
        "sync_tasks",
        sa.Column("purpose", sa.String(12), nullable=False, server_default="inventory"),
    )
    op.add_column("sync_tasks", sa.Column("config_version", sa.Integer))


def downgrade():
    op.drop_column("sync_tasks", "config_version")
    op.drop_column("sync_tasks", "purpose")
    op.drop_table("charging_interfaces")
