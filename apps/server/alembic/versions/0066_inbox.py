"""Enable per-account inbox read receipts and explicit reply requests."""

import sqlalchemy as sa

from alembic import op

revision = "0066"
down_revision = "0065"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "users",
        sa.Column(
            "inbox_since", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )
    op.add_column(
        "articles",
        sa.Column("requires_reply", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.create_check_constraint(
        "ck_article_requires_reply",
        "articles",
        "NOT requires_reply OR (kind = 'notice' AND audience IN ('all', 'operator'))",
    )
    op.create_table(
        "inbox_reads",
        sa.Column(
            "user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.Column("message_key", sa.String(100), primary_key=True),
    )


def downgrade():
    op.drop_table("inbox_reads")
    op.drop_constraint("ck_article_requires_reply", "articles", type_="check")
    op.drop_column("articles", "requires_reply")
    op.drop_column("users", "inbox_since")
