"""Supply the actions behind existing role menus. Only changed roles need a fresh login."""

import sqlalchemy as sa

from alembic import op
from app.menu_grants_v1 import expand_menu_grants

revision = "0074"
down_revision = "0073"
branch_labels = None
depends_on = None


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
    changed = []
    for row in db.execute(sa.select(profiles)).mappings():
        grants = expand_menu_grants(row["base_role"], row["permissions"])
        if set(grants) == set(row["permissions"]):
            continue
        db.execute(
            profiles.update()
            .where(profiles.c.id == row["id"])
            .values(permissions=grants, version=profiles.c.version + 1)
        )
        changed.append(row["id"])
    if changed:
        users = "SELECT id FROM users WHERE role_profile_id = ANY(:changed)"
        for table, predicate in (
            ("login_sessions", f"user_id IN ({users})"),
            ("sms_challenges", f"user_id IN ({users})"),
            (
                "enrollment_sessions",
                f"registration_id IN (SELECT id FROM registrations WHERE user_id IN ({users}))",
            ),
            (
                "staff_applicant_sessions",
                f"application_id IN (SELECT id FROM staff_applications WHERE user_id IN ({users}))",
            ),
        ):
            db.execute(sa.text(f"DELETE FROM {table} WHERE {predicate}"), {"changed": changed})


def downgrade():
    raise RuntimeError("Original role grants cannot be inferred. Restore the pre-upgrade backup.")
