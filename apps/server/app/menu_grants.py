"""Current role-menu policy. Migration 0074 continues to use the original expansion."""

from app.menu_grants_v1 import expand_menu_grants as expand_v1


def expand_menu_grants(role: str, grants: list[str]) -> list[str]:
    if role != "association":
        # The regulator menu already includes rating management capabilities.
        return expand_v1(role, grants)
    result = set(grants)
    for module in ("stations", "ratings"):
        if f"{module}.read" in result:
            result.add(f"{module}.export")
    return sorted(result)
