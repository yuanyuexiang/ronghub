"""Stage charging changes separately from live, versioned connections."""

import sqlalchemy as sa

from alembic import op

revision = "0072"
down_revision = "0071"
branch_labels = None
depends_on = None


def upgrade():
    for name, parent, columns in [
        (
            "charging_interface_changes",
            "charging_interfaces",
            [
                sa.Column("service_origin", sa.String(280), nullable=False),
                sa.Column("client_operator_id", sa.String(9), nullable=False),
                sa.Column("sealed_config", sa.Text, nullable=False),
                sa.Column("policy_hash", sa.String(64)),
                sa.Column("reviewed_at", sa.DateTime(timezone=True)),
            ],
        ),
        (
            "charging_push_changes",
            "charging_push_channels",
            [
                sa.Column("sender_id", sa.String(9), nullable=False),
                sa.Column("methods", sa.JSON, nullable=False),
            ],
        ),
    ]:
        op.create_table(
            name,
            sa.Column(
                "operator_id",
                sa.Integer,
                sa.ForeignKey(f"{parent}.operator_id", ondelete="CASCADE"),
                primary_key=True,
            ),
            sa.Column("status", sa.String(20), nullable=False),
            sa.Column("version", sa.Integer, nullable=False),
            sa.Column("upstream_operator_id", sa.String(9), nullable=False),
            sa.Column("contact_name", sa.String(80), nullable=False),
            sa.Column("contact_phone", sa.String(80), nullable=False),
            sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("note", sa.String(300)),
            *columns,
        )


def downgrade():
    op.drop_table("charging_push_changes")
    op.drop_table("charging_interface_changes")
