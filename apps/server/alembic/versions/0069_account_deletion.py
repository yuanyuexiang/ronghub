"""Keep audit and business references when a managed account is deleted."""

import sqlalchemy as sa

from alembic import op

revision = "0069"
down_revision = "0068"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("deleted_at", sa.DateTime(timezone=True)))
    op.create_check_constraint(
        "ck_users_deleted_disabled", "users", "deleted_at IS NULL OR NOT enabled"
    )


def downgrade():
    op.drop_constraint("ck_users_deleted_disabled", "users", type_="check")
    op.drop_column("users", "deleted_at")
