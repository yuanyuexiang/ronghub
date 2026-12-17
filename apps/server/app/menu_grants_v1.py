"""Menu policy shared with migration 0074. Keep v1 frozen for reproducible upgrades."""

# Enumerate actions explicitly. A new permission (especially content.public) must
# never be granted implicitly just because it belongs to the same module.
_COMMON = {
    "stations.read": "export",
    "ratings.read": "export",
}
_OPERATOR = {
    "applications.read": "create edit materials submit withdraw export",
    "subsidy.read": "create edit materials submit withdraw export",
    # 申报材料填报 is a separate menu, selected with ratings.create.
    "ratings.read": "edit materials submit withdraw",
    "hazards.read": "materials reply export",
    "inspections.read": "materials reply export",
    "alerts.read": "export",
    "content.read": "reply notice_export",
    "companies.read": "write export",
    "orders.read": "export",
    "statistics.read": "export",
}
_ASSOCIATION = {"ratings.read": "review publish delist standards"}
_REGULATOR = {
    "audits.read": "export",
    "registrations.read": "review",
    "companies.read": "status",
    "ratings.read": "create",
    "applications.read": "review",
    "sync.read": "write",
    "subsidy.read": "adjust review disburse policies",
    "hazards.read": "create close",
    "inspections.read": "assign return close",
    "alerts.read": "rules notifications samples acknowledge",
    # 信息发布 and 监管协议开发 have separate menu keys.
    "content.manage": "create edit publish withdraw delete export",
}

# Regulators also need the operator / association grants for delegation.
_BY_ROLE = {
    "regulator": (_COMMON, _OPERATOR, _ASSOCIATION, _REGULATOR),
    "operator": (_COMMON, _OPERATOR),
    "association": (_COMMON, _ASSOCIATION),
}


def expand_menu_grants(role: str, grants: list[str]) -> list[str]:
    result = set(grants)
    if role == "regulator" and "companies.read" in result:
        result.add("registrations.read")
    for group in _BY_ROLE.get(role, ()):
        for menu, actions in group.items():
            if menu in result:
                module = menu.split(".")[0]
                result.update(f"{module}.{action}" for action in actions.split())
    return sorted(result)
