"""Keep sealed charging callback logs separate from receipts and commissioning evidence."""

import sqlalchemy as sa

from alembic import op

revision = "0073"
down_revision = "0072"
branch_labels = None
depends_on = None


def upgrade():
    op.create_index("ix_charging_push_received", "charging_push_receipts", ["received_at", "id"])
    op.create_table(
        "charging_push_logs",
        sa.Column(
            "receipt_id",
            sa.Integer(),
            sa.ForeignKey("charging_push_receipts.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("sealed_log", sa.Text(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False, index=True),
    )
    op.create_table(
        "charging_push_verifications",
        sa.Column(
            "operator_id",
            sa.Integer(),
            sa.ForeignKey("charging_push_channels.operator_id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("method", sa.String(40), primary_key=True),
        sa.Column("source", sa.String(50), nullable=False),
        sa.Column("config_version", sa.Integer(), nullable=False),
    )
    op.execute("""
        INSERT INTO charging_push_verifications (operator_id, method, source, config_version)
        SELECT DISTINCT ON (operator_id, method) operator_id, method, source, config_version
        FROM charging_push_receipts
        WHERE is_test AND status = 'verified'
        ORDER BY operator_id, method, config_version DESC, id DESC
    """)


def downgrade():
    op.drop_table("charging_push_verifications")
    op.drop_table("charging_push_logs")
    op.drop_index("ix_charging_push_received", table_name="charging_push_receipts")
