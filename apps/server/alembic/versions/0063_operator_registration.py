"""Operator registration per prototype HfCrDIMuhD: no applicant password, required district.

The account is issued at approval (contact phone as username, temporary password).
Older rows keep their password hash and a NULL district.
"""

import sqlalchemy as sa

from alembic import op

revision = "0063"
down_revision = "0062"
branch_labels = None
depends_on = None


def upgrade():
    op.alter_column("registrations", "password_hash", existing_type=sa.String(255), nullable=True)
    op.add_column("registrations", sa.Column("district", sa.String(20), nullable=True))


def downgrade():
    if op.get_bind().scalar(
        sa.text("SELECT EXISTS (SELECT 1 FROM registrations WHERE password_hash IS NULL)")
    ):
        raise RuntimeError("Refuse downgrade: registrations without applicant passwords exist")
    op.drop_column("registrations", "district")
    op.alter_column("registrations", "password_hash", existing_type=sa.String(255), nullable=False)
