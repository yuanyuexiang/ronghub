"""Retire association rating actions without changing any historical actor or decision."""

import sqlalchemy as sa

from alembic import op

revision = "0075"
down_revision = "0074"
branch_labels = None
depends_on = None

ACTIONS = {"ratings.review", "ratings.publish", "ratings.delist", "ratings.standards"}


def upgrade():
    db = op.get_bind()
    db.execute(sa.text("SELECT pg_advisory_xact_lock(78230012)"))
    profiles = sa.table(
        "role_profiles",
        sa.column("id", sa.Integer),
        sa.column("base_role", sa.String),
        sa.column("permissions", sa.JSON),
        sa.column("version", sa.Integer),
    )
    # 0074 already provisioned regulator menus. Preserve narrower explicit API grants.
    for row in db.execute(
        sa.select(profiles).where(profiles.c.base_role == "association")
    ).mappings():
        grants = [p for p in row["permissions"] if p not in ACTIONS and p != "ratings.write"]
        if grants != row["permissions"]:
            db.execute(
                profiles.update()
                .where(profiles.c.id == row["id"])
                .values(permissions=grants, version=profiles.c.version + 1)
            )
    # Refresh both the old and new menus, including accounts without a custom profile.
    db.execute(sa.text("""
        DELETE FROM login_sessions WHERE user_id IN (
            SELECT u.id FROM users u LEFT JOIN role_profiles p ON p.id = u.role_profile_id
            WHERE u.role IN ('regulator', 'association')
              AND (u.role_profile_id IS NULL OR p.permissions::jsonb ? 'ratings.read')
        )
    """))


def downgrade():
    raise RuntimeError("Original rating grants cannot be inferred. Restore the pre-upgrade backup.")
