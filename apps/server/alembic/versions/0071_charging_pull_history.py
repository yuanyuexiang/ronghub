"""Keep migrated pull metadata separate from approved connections and credentials."""

import sqlalchemy as sa

from alembic import op

revision = "0071"
down_revision = "0070"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "charging_pull_history",
        sa.Column("operator_id", sa.Integer, sa.ForeignKey("operators.id"), primary_key=True),
        sa.Column("source", sa.String(50), nullable=False),
        sa.Column("service_origin", sa.String(280), nullable=False),
        sa.Column("client_operator_id", sa.String(9), nullable=False),
        sa.Column("upstream_operator_id", sa.String(9), nullable=False),
        sa.Column("last_success_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            r"service_origin ~ '^https?://([a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(:[0-9]{1,5})?$'",
            name="ck_charging_pull_history_origin",
        ),
    )


def downgrade():
    op.drop_table("charging_pull_history")
