"""Registration materials separate the business licence from other qualifications.

Prototype HfCrDIMuhD shows two upload slots. Existing rows stay NULL (unclassified).
"""

import sqlalchemy as sa

from alembic import op

revision = "0062"
down_revision = "0061"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("registration_attachments", sa.Column("kind", sa.String(32), nullable=True))
    op.create_check_constraint(
        "ck_registration_attachment_kind",
        "registration_attachments",
        "kind IS NULL OR kind IN ('business_license', 'other')",
    )


def downgrade():
    op.drop_constraint(
        "ck_registration_attachment_kind", "registration_attachments", type_="check"
    )
    op.drop_column("registration_attachments", "kind")
