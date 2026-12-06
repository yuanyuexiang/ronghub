"""Per-device actual subsidy amounts set at review (prototype agcD3RUmq 设备运行明细).

Each adjust action that names devices records their new actual amounts; the claim total
moves by the same difference. Rows go with their claim and action.
"""

import sqlalchemy as sa

from alembic import op

revision = "0064"
down_revision = "0063"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "subsidy_device_adjustments",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "claim_id",
            sa.Integer(),
            sa.ForeignKey("subsidy_claims.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "action_id",
            sa.Integer(),
            sa.ForeignKey("subsidy_actions.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("equipment_code", sa.String(100), nullable=False),
        sa.Column("amount", sa.Numeric(18, 2), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("amount >= 0", name="ck_subsidy_device_adjustment_amount"),
    )
    op.create_index(
        "ix_subsidy_device_adjustments_claim_id", "subsidy_device_adjustments", ["claim_id"]
    )


def downgrade():
    op.drop_index("ix_subsidy_device_adjustments_claim_id", "subsidy_device_adjustments")
    op.drop_table("subsidy_device_adjustments")
