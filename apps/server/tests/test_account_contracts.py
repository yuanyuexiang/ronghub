import secrets

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import delete, func, select

from app.db import SessionLocal
from app.main import app
from app.models import Audit, RoleProfile, User
from app.routers import accounts as routes


def login(name, password):
    client = TestClient(app, client=("grant-contract-" + secrets.token_hex(6), 1))
    result = client.post("/api/v1/auth/login", json={"username": name, "password": password})
    assert result.status_code == 200, result.text
    return client, {"x-csrf-token": result.json()["csrf_token"]}


@pytest.mark.parametrize("enabled", [True, False])
def test_delete_account_revokes_access_and_preserves_audit(accounts, staff, enabled):
    names, password, station_ids = accounts
    with SessionLocal.begin() as db:
        profile = RoleProfile(
            name="delete-contract-" + secrets.token_hex(8),
            base_role="operator",
            permissions=["stations.read"],
        )
        db.add(profile)
        db.flush()
        profile_id = profile.id
        target = db.scalar(select(User).where(User.username == names[0]))
        target.role_profile_id = profile_id
        target_id = target.id
        db.add(Audit(user_id=target_id, action="station.read", object_id=station_ids[0]))
        issuer_id = db.scalar(select(User.id).where(User.username == staff[0][0]))

    regulator, headers = login(staff[0][0], password)
    owner, owner_headers = login(names[0], password)
    if not enabled:
        with SessionLocal.begin() as db:
            db.get(User, target_id).enabled = False

    url = f"/api/v1/accounts/{target_id}"
    try:
        denied = owner.delete(url, params={"version": 1}, headers=owner_headers)
        assert denied.status_code == (403 if enabled else 401)
        assert regulator.delete(
            f"/api/v1/accounts/{issuer_id}", params={"version": 1}, headers=headers
        ).status_code == 403
        assert regulator.delete(url, params={"version": 2}, headers=headers).status_code == 409
        assert regulator.get("/api/v1/accounts", params={"q": names[0]}).json()["total"] == 1
        response = regulator.delete(url, params={"version": 1}, headers=headers)
        assert response.status_code == 200 and response.json() == {"ok": True}
        assert regulator.get("/api/v1/accounts", params={"q": names[0]}).json()["total"] == 0
        export = regulator.get("/api/v1/accounts/export", params={"q": names[0]})
        assert export.status_code == 200 and names[0] not in export.text
        assert regulator.delete(url, params={"version": 2}, headers=headers).status_code == 404
        assert owner.get("/api/v1/auth/me").status_code == 401
        assert owner.post(
            "/api/v1/auth/login", json={"username": names[0], "password": password}
        ).status_code == 401
        with SessionLocal() as db:
            target = db.get(User, target_id)
            assert target.deleted_at is not None and not target.enabled
            assert target.role_profile_id is None
            assert db.scalar(select(Audit).where(Audit.user_id == target_id)) is not None
            event = db.scalar(
                select(Audit).where(Audit.user_id == issuer_id, Audit.action == "account.delete")
            )
            assert event.object_id == target_id
            assert event.detail["before"]["role_profile_id"] == profile_id
            assert event.detail["before"]["enabled"] is enabled
    finally:
        regulator.close()
        owner.close()
        with SessionLocal.begin() as db:
            db.get(User, target_id).role_profile_id = None
            db.flush()
            db.execute(delete(RoleProfile).where(RoleProfile.id == profile_id))


@pytest.mark.parametrize(
    "operation", ["role-create", "role-edit", "account-create", "account-edit"]
)
def test_invalid_management_response_rolls_back_grants_accounts_audit_and_revocation(
    accounts, staff, monkeypatch, operation
):
    names, password, _ = accounts
    with SessionLocal.begin() as db:
        profile = RoleProfile(
            name="contract-" + secrets.token_hex(8),
            base_role="operator",
            permissions=["stations.read"],
        )
        db.add(profile)
        db.flush()
        pid = profile.id
        target = db.scalar(select(User).where(User.username == names[0]))
        uid = target.id
        target.role_profile_id = pid
    reg, headers = login(staff[0][0], password)
    owner, _ = login(names[0], password)
    try:
        before = owner.get("/api/v1/auth/me").json()
        with SessionLocal() as db:
            counts = [
                db.scalar(select(func.count()).select_from(model))
                for model in [User, RoleProfile, Audit]
            ]
        new_name = "new-contract-" + secrets.token_hex(8)
        function = "profile_output" if operation.startswith("role-") else "account_output"
        original = getattr(routes, function)
        with monkeypatch.context() as patch:
            patch.setattr(routes, function, lambda *args: {**original(*args), "version": 0})
            with pytest.raises(ValidationError):
                if operation == "role-create":
                    reg.post(
                        "/api/v1/roles",
                        headers=headers,
                        json={
                            "name": new_name,
                            "base_role": "operator",
                            "permissions": ["stations.read"],
                        },
                    )
                elif operation == "role-edit":
                    reg.patch(
                        f"/api/v1/roles/{pid}",
                        headers=headers,
                        json={
                            "version": 1,
                            "name": new_name,
                            "base_role": "operator",
                            "permissions": ["stations.read", "applications.read"],
                        },
                    )
                elif operation == "account-create":
                    with SessionLocal() as db:
                        oid = db.get(User, uid).operator_id
                    reg.post(
                        "/api/v1/accounts",
                        headers=headers,
                        json={
                            "username": new_name,
                            "password": password,
                            "role_profile_id": pid,
                            "operator_id": oid,
                        },
                    )
                else:
                    reg.patch(
                        f"/api/v1/accounts/{uid}",
                        headers=headers,
                        json={
                            "version": 1,
                            "role_profile_id": pid,
                            "enabled": False,
                            "allowed_districts": [],
                            "reason": "rollback proof",
                        },
                    )
        assert owner.get("/api/v1/auth/me").json() == before
        with SessionLocal() as db:
            assert [
                db.scalar(select(func.count()).select_from(model))
                for model in [User, RoleProfile, Audit]
            ] == counts
            profile = db.get(RoleProfile, pid)
            target = db.get(User, uid)
            assert profile.version == 1 and profile.permissions == ["stations.read"]
            assert target.version == 1 and target.enabled and target.allowed_districts is None
        listing = reg.get("/api/v1/accounts", params={"q": names[0]}).json()
        assert listing["total"] == 1
        assert set(listing["items"][0]) == {
            "id",
            "username",
            "role",
            "operator_id",
            "enabled",
            "must_change_password",
            "role_profile_id",
            "version",
            "allowed_districts",
            "permissions",
            "display_name",
            "masked_phone",
            "review_state",
            "modified_at",
            "modified_by",
        }
        assert owner.get("/api/v1/accounts/options").status_code == 403
    finally:
        reg.close()
        owner.close()
        with SessionLocal.begin() as db:
            db.get(User, uid).role_profile_id = None
            db.flush()
            db.execute(delete(RoleProfile).where(RoleProfile.id == pid))


def test_management_list_total_and_grants_use_one_snapshot(accounts, staff):
    from sqlalchemy import event

    from app.db import engine

    names, password, _ = accounts
    reg, _ = login(staff[0][0], password)
    with SessionLocal() as db:
        uid = db.scalar(select(User.id).where(User.username == names[0]))
    changed = False

    def concurrent_rename(connection, cursor, statement, parameters, context, executemany):
        nonlocal changed
        if not changed and "FROM users" in statement and "ORDER BY users.id" in statement:
            changed = True
            with SessionLocal.begin() as other:
                other.get(User, uid).username = "concurrent-" + secrets.token_hex(8)

    event.listen(engine, "after_cursor_execute", concurrent_rename)
    try:
        response = reg.get("/api/v1/accounts", params={"q": names[0]})
    finally:
        event.remove(engine, "after_cursor_execute", concurrent_rename)
        reg.close()
    assert changed and response.status_code == 200, response.text
    assert response.json()["total"] == 1
    assert [row["username"] for row in response.json()["items"]] == [names[0]]


def test_role_delete_requires_current_version_and_no_linked_accounts(accounts, staff):
    names, password, _ = accounts
    with SessionLocal.begin() as db:
        profile = RoleProfile(
            name="delete-role-" + secrets.token_hex(8),
            base_role="operator",
            permissions=["stations.read"],
        )
        db.add(profile)
        db.flush()
        pid = profile.id
        target = db.scalar(select(User).where(User.username == names[0]))
        uid, previous = target.id, target.role_profile_id
        target.role_profile_id = pid
    reg, headers = login(staff[0][0], password)
    try:
        path = f"/api/v1/roles/{pid}"
        # Prototype nvGX7ms6t 删除: a role still linked to accounts stays.
        linked = reg.delete(path, headers=headers, params={"version": 1})
        assert linked.status_code == 409 and "关联账号" in linked.json()["detail"]
        with SessionLocal.begin() as db:
            db.get(User, uid).role_profile_id = previous
        assert reg.delete(path, headers=headers, params={"version": 2}).status_code == 409
        assert reg.delete(path, headers=headers).status_code == 422
        assert reg.delete(path, headers=headers, params={"version": 1}).json() == {"ok": True}
        with SessionLocal() as db:
            assert db.get(RoleProfile, pid) is None
            assert db.scalar(
                select(func.count())
                .select_from(Audit)
                .where(Audit.action == "role.delete", Audit.object_id == pid)
            )
    finally:
        reg.close()
        with SessionLocal.begin() as db:
            db.get(User, uid).role_profile_id = previous
            db.execute(delete(Audit).where(Audit.object_id == pid, Audit.action.like("role.%")))
            db.execute(delete(RoleProfile).where(RoleProfile.id == pid))
