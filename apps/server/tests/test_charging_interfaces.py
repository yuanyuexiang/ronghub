import secrets
from contextlib import ExitStack

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import delete, select

from app.charging_interfaces import candidate, validate_cloud_pull
from app.config import ChargingEndpoint, settings
from app.customer_charging import ChargingSyncError, StationPull
from app.db import SessionLocal
from app.main import app
from app.models import (
    ChargingInterface,
    ChargingPullHistory,
    Connector,
    Equipment,
    RoleProfile,
    Station,
    SyncTask,
    User,
    now,
)
from app.pull_verification import resume_pending
from app.sync import claim, execute


def test_cloud_pull_preflight_checks_key_unique_destinations_and_http_opt_in(monkeypatch):
    monkeypatch.setattr(settings, "allowed_origins", ["https://cloud.example.test"])
    endpoint = ChargingEndpoint(
        base_url="https://provider.example.test/api/", area_codes={"350102": "鼓楼区"}
    )
    monkeypatch.setattr(settings, "charging_interface_endpoints", {"test": endpoint})
    monkeypatch.setattr(settings, "charging_interface_key", None)
    with pytest.raises(ValueError):
        validate_cloud_pull()
    monkeypatch.setattr(
        settings, "charging_interface_key", SecretStr(Fernet.generate_key().decode())
    )
    validate_cloud_pull()
    duplicate = endpoint.model_copy(update={"base_url": endpoint.base_url.rstrip("/")})
    monkeypatch.setitem(settings.charging_interface_endpoints, "other", duplicate)
    with pytest.raises(ValueError):
        validate_cloud_pull()
    monkeypatch.delitem(settings.charging_interface_endpoints, "other")
    monkeypatch.setattr(endpoint, "base_url", "http://provider.example.test/api")
    with pytest.raises(ValueError):
        validate_cloud_pull()
    monkeypatch.setattr(endpoint, "allow_http", True)
    validate_cloud_pull()
    for invalid in (
        "ftp://provider.example.test/api",
        "http://user@provider.example.test/api",
        "http://provider.example.test/api?q=1",
        "http://provider.example.test:0",
    ):
        monkeypatch.setattr(endpoint, "base_url", invalid)
        with pytest.raises(ValueError):
            validate_cloud_pull()


@pytest.mark.parametrize("scheme", ["https", "http"])
def test_interface_automatic_verification_and_inventory(accounts, staff, monkeypatch, scheme):
    names, password, station_ids = accounts
    staff_names, _ = staff
    tag = secrets.token_hex(5)
    address = f"{scheme}://charging.example.test:8080/private-path"
    monkeypatch.setattr(settings, "allowed_origins", ["https://cloud.example.test"])
    monkeypatch.setattr(settings, "charging_integration", None)
    monkeypatch.setattr(
        settings, "charging_interface_key", SecretStr(Fernet.generate_key().decode())
    )
    endpoint_config = ChargingEndpoint(
        base_url=address + "/", area_codes={"350102": "鼓楼区"}, allow_http=scheme == "http"
    )
    monkeypatch.setattr(settings, "charging_interface_endpoints", {tag: endpoint_config})
    validate_cloud_pull()
    with SessionLocal() as db:
        operator_id, other_id = [db.get(Station, sid).operator_id for sid in station_ids]

    source = f"customer-{tag}-UPSTRM001"
    external_id = tag + "-station"
    record = {
        "external_id": external_id,
        "name": "对接测试场站",
        "district": "鼓楼区",
        "address": "联调样本",
        "power_kw": "120",
        "equipment": [],
    }
    batch = StationPull([record], excluded=0, invalid=0)

    def pull(config, client, since):
        assert config.base_url == address
        return batch

    monkeypatch.setattr("app.sync.pull_stations", pull)
    endpoint = "/api/v1/charging-interfaces"
    own = endpoint + "/me"
    own_sync = "/api/v1/sync/tasks/me"
    sync_request = {"request_key": f"operator-{tag}"}
    submission = {
        "version": 0,
        "base_url": address,
        "client_operator_id": "CLIENT001",
        "upstream_operator_id": "UPSTRM001",
        "contact_name": "联调人员",
        "contact_phone": "0591-00000000",
        "operator_secret": "example-test-secret",
        "sig_secret": "example-signature-secret",
        "data_secret": "0123456789ABCDEF",
        "data_iv": "FEDCBA9876543210",
    }

    def run_sync(purpose, success=True):
        with SessionLocal() as db:
            task_id = db.scalar(
                select(SyncTask.id)
                .where(SyncTask.source == source, SyncTask.purpose == purpose)
                .order_by(SyncTask.id.desc())
                .limit(1)
            )
        assert task_id is not None
        assert execute(claim(task_id)) is success

    def inbox(client, kind):
        response = client.get("/api/v1/inbox", params={"kind": kind})
        assert response.status_code == 200, response.text
        return [item for item in response.json()["items"] if item["target"] == "charging_interface"]

    try:
        with ExitStack() as stack:
            clients = []
            for index, username in enumerate([*names, *staff_names]):
                client = stack.enter_context(
                    TestClient(app, client=(f"interface-{tag}-{index}", 1))
                )
                login = client.post(
                    "/api/v1/auth/login", json={"username": username, "password": password}
                )
                assert login.status_code == 200, login.text
                client.headers["x-csrf-token"] = login.json()["csrf_token"]
                clients.append(client)
            operator, other, regulator, association = clients
            company = operator.get(own).json()
            assert company["submission_enabled"] and company["interface"] is None
            assert not company["pull_available"] and company["previous_pull"] is None
            assert (
                company["operator_name"]
                == operator.get(f"/api/v1/stations/{station_ids[0]}").json()["operator_name"]
            )
            assert other.get(own).json()["operator_name"] != company["operator_name"]
            unconfigured = operator.get(own_sync).json()
            assert unconfigured["available"] is False and unconfigured["task"] is None
            assert "填写接入资料" in unconfigured["unavailable_reason"]
            assert operator.post(own_sync, json=sync_request).status_code == 409

            def review(action, version, note="", target=operator_id):
                return regulator.post(
                    f"{endpoint}/{target}/review",
                    json={"action": action, "version": version, "note": note},
                )

            invalid = operator.post(own, json={**submission, "data_iv": "invalid-private-iv"})
            assert invalid.status_code == 422
            assert "invalid-private-iv" not in invalid.text
            invalid = operator.post(own, json={**submission, "base_url": address + "?token=bad"})
            assert invalid.status_code == 422 and "private-path" not in invalid.text
            assert invalid.json()["detail"][0]["loc"] == ["body", "base_url"]
            response = operator.post(own, json={**submission, "base_url": address + "-other"})
            assert response.status_code == 200, response.text
            assert response.json()["status"] == "blocked"
            assert not response.json()["destination_ready"]
            assert "授权清单" in operator.get(own_sync).json()["unavailable_reason"]
            assert "private-path" not in response.text
            for action in ("verify", "approve", "reject"):
                assert review(action, 1).status_code == 422
            assert not inbox(regulator, "tasks")
            # Blocked saves must stay editable without an administrator returning them.
            response = operator.post(
                own, json={**submission, "version": 1, "base_url": address + "-again"}
            )
            assert response.json()["status"] == "blocked"
            with SessionLocal() as db:
                assert (
                    db.scalar(select(SyncTask.id).where(SyncTask.operator_id == operator_id))
                    is None
                )
            # Old pending entries and delayed endpoint authorization recover without a resubmission.
            with monkeypatch.context() as deployment:
                deployment.setattr(endpoint_config, "allow_http", False)
                response = operator.post(own, json={**submission, "version": 2, "allow_http": True})
                assert response.status_code == 200, response.text
                if scheme == "http":
                    assert response.json()["status"] == "blocked"
                    assert "HTTP" in response.json()["verification_note"]
                    assert operator.post(own_sync, json=sync_request).status_code == 409
                else:
                    assert response.json()["verification_status"] == "pending"
            resume_pending()
            resume_pending()
            assert operator.get(own).json()["interface"]["verification_status"] == "pending"
            assert "自动校验" in operator.get(own_sync).json()["unavailable_reason"]
            assert operator.get(own_sync).json()["verifying"]
            assert operator.post(own, json={**submission, "version": 3}).status_code == 409
            assert (
                "example-test-secret" not in response.text and "private-path" not in response.text
            )
            with SessionLocal() as db:
                sealed = db.get(ChargingInterface, operator_id).sealed_config
                assert all(
                    value not in sealed for value in (address, submission["operator_secret"])
                )
            assert other.get(own).json()["interface"] is None
            assert (
                operator.get(endpoint).status_code == association.get(endpoint).status_code == 403
            )
            assert (
                operator.post(
                    f"{endpoint}/{operator_id}/review", json={"action": "pause", "version": 3}
                ).status_code
                == 403
            )
            assert not inbox(regulator, "tasks")
            assert review("approve", 3).status_code == 422
            with monkeypatch.context() as offline:

                def connection_error(*args):
                    raise ChargingSyncError("connection")

                offline.setattr("app.sync.pull_stations", connection_error)
                run_sync("verify", success=False)
                resume_pending()
                waiting = operator.get(own).json()
                assert waiting["interface"]["verification_status"] == "retry"
                assert "连接失败" in waiting["interface"]["verification_note"]
                assert not waiting["pull_available"]
            with SessionLocal.begin() as db:
                retry = db.scalars(select(SyncTask).where(SyncTask.source == source)).one()
                retry.available_at = now()
            run_sync("verify")
            with SessionLocal() as db:
                assert db.scalar(select(Station.id).where(Station.source == source)) is None
                assert list(
                    db.scalars(
                        select(SyncTask.purpose)
                        .where(SyncTask.source == source)
                        .order_by(SyncTask.id)
                    )
                ) == ["verify", "inventory"]
            result = regulator.get(endpoint)
            assert result.status_code == 200, result.text
            row = next(
                item for item in result.json()["items"] if item["operator_id"] == operator_id
            )
            assert row["status"] == "approved" and row["version"] == 4
            assert not inbox(regulator, "tasks")
            assert any("已自动启用" in item["title"] for item in inbox(operator, "messages"))
            assert not inbox(other, "messages")
            assert operator.get(own).json()["last_success_at"] is None
            run_sync("inventory")
            active = operator.get(own).json()
            assert active["pull_available"] and active["last_success_at"]
            with SessionLocal() as db:
                station = db.scalar(select(Station).where(Station.source == source))
                assert station.operator_id == operator_id and station.status == "pending"
            overview = operator.get("/api/v1/dashboard/operator-overview").json()
            assert overview["customer_inventory"]["stations"] == 1

            initial = operator.get(own_sync).json()
            assert initial["available"] is True
            assert initial["unavailable_reason"] is None
            assert initial["task"]["result"]["stations_created"] == 1
            assert initial["task"]["result"]["stations_updated"] == 0
            if scheme == "http":
                with monkeypatch.context() as deployment:
                    deployment.setattr(endpoint_config, "allow_http", False)
                    blocked = operator.get(own).json()
                    assert not blocked["pull_available"]
                    assert blocked["interface"]["status"] == "blocked"
                    assert "HTTP" in blocked["interface"]["verification_note"]
                    assert operator.post(own_sync, json=sync_request).status_code == 409
            with monkeypatch.context() as deployment:
                deployment.setattr(endpoint_config, "area_codes", {"350103": "台江区"})
                changed = operator.get(own).json()
                assert not changed["pull_available"]
                assert "授权范围已变更" in changed["interface"]["verification_note"]
                assert not operator.get(own_sync).json()["verifying"]
            assert other.get(own_sync).json() == unconfigured
            assert (
                other.post(
                    own_sync, json={**sync_request, "operator_id": operator_id, "source": source}
                ).status_code
                == 409
            )
            assert association.get(own_sync).status_code == 403
            assert (
                operator.post(
                    own_sync, json=sync_request, headers={"x-csrf-token": "invalid"}
                ).status_code
                == 403
            )
            # An older menu-only role must be able to start a real inventory task
            # without application submission rights or access to a second operator.
            with SessionLocal.begin() as db:
                profile = RoleProfile(
                    name=f"access-menu-{tag}",
                    base_role="operator",
                    permissions=["stations.read", "applications.read"],
                )
                db.add(profile)
                db.flush()
                user = db.scalar(select(User).where(User.username == names[0]))
                previous = user.role_profile_id
                user.role_profile_id = profile_id = profile.id
                user_id = user.id
            try:
                # A missing deployment allowlist is a connection problem, independent of the role.
                with monkeypatch.context() as deployment:
                    deployment.setattr(settings, "charging_interface_endpoints", None)
                    blocked = operator.get(own_sync).json()
                    assert blocked["available"] is False and blocked["task"] is None
                    assert "配置不可用" in blocked["unavailable_reason"]
                    assert "授权清单" in blocked["unavailable_reason"]
                    assert operator.post(own_sync, json=sync_request).status_code == 409
                assert operator.get(own_sync).json()["available"] is True
                manual = operator.post(own_sync, json={**sync_request, "operator_id": other_id})
            finally:
                with SessionLocal.begin() as db:
                    db.get(User, user_id).role_profile_id = previous
                    db.flush()
                    db.execute(delete(RoleProfile).where(RoleProfile.id == profile_id))
            assert manual.status_code == 202, manual.text
            assert manual.json()["operator_id"] == operator_id
            task_id = manual.json()["id"]
            assert operator.post(own_sync, json=sync_request).json()["id"] == task_id
            assert (
                operator.post(own_sync, json={"request_key": f"another-{tag}"}).status_code == 409
            )
            run_sync("inventory")
            latest = operator.get(own_sync).json()["task"]
            assert latest["id"] == task_id and latest["status"] == "succeeded"
            assert latest["result"]["stations"] == 1
            assert latest["result"]["stations_created"] == latest["result"]["stations_updated"] == 0

            response = other.post(own, json=submission)
            assert response.json()["status"] == "failed" and "归属" in response.text
            assert not other.get(own_sync).json()["available"]
            assert review("pause", 3, "暂停测试").status_code == 409
            # An operator can rotate just one key. The old connection stays live through
            # validation and failure. Previous checks cannot activate a new version.
            edit = {
                key: submission[key]
                for key in ("client_operator_id", "upstream_operator_id", "contact_phone")
            }
            edit.update(version=4, contact_name="新对接人", base_url="", data_iv="")
            assert other.post(own, json=edit).status_code == 409
            assert operator.post(own, json={**edit, "contact_name": "联调人员"}).status_code == 422
            pending = operator.post(own, json=edit)
            assert pending.status_code == 200, pending.text
            assert pending.json()["effective"]["contact_name"] == "联调人员"
            assert pending.json()["changed_fields"] == ["contact_name"]
            assert operator.post(own, json=edit).status_code == 409
            assert operator.get(own_sync).json()["available"]
            assert not inbox(regulator, "tasks")
            with monkeypatch.context() as provider:
                bad = StationPull([], excluded=1, invalid=int(scheme == "http"))
                provider.setattr("app.sync.pull_stations", lambda *args: bad)
                run_sync("verify", success=False)
            resume_pending()
            status = operator.get(own).json()
            assert status["pull_available"] and status["interface"]["status"] == "failed"
            assert ("不完整" if scheme == "http" else "授权范围") in status["interface"]["note"]
            assert status["interface"]["effective"]["version"] == 4
            assert status["events"][0]["action"] == "auto_fail"
            assert (
                operator.post(
                    own, json={**edit, "version": 6, "sig_secret": "test-rotated-key"}
                ).status_code
                == 200
            )
            proposal = operator.get(own).json()["interface"]
            assert set(proposal["changed_fields"]) == {"sig_secret", "contact_name"}
            assert review("approve", 7).status_code == 422
            with SessionLocal() as db:
                approved = db.get(ChargingInterface, operator_id)
                assert approved.version == 4
                assert candidate(approved).sig_secret.get_secret_value() == submission["sig_secret"]
            run_sync("verify")
            run_sync("inventory")
            details = operator.get(own)
            assert details.json()["interface"]["effective"] is None
            assert details.json()["interface"]["contact_name"] == "新对接人"
            assert "test-rotated-key" not in details.text and "private-path" not in details.text
            with SessionLocal() as db:
                updated = candidate(db.get(ChargingInterface, operator_id))
                assert updated.sig_secret.get_secret_value() == "test-rotated-key"
                assert updated.data_iv.get_secret_value() == submission["data_iv"]
                assert updated.base_url == address
            # A scheduled verification must never undo a later pause.
            edit.update(version=8, contact_name="待校验变更")
            assert operator.post(own, json=edit).json()["status"] == "pending"
            assert review("pause", 8, "暂停测试").json()["status"] == "paused"
            run_sync("verify", success=False)
            resume_pending()
            assert operator.get(own).json()["interface"]["status"] == "paused"
            paused = operator.get(own_sync).json()
            assert paused["available"] is False and paused["task"] is None
            assert "已暂停" in paused["unavailable_reason"]
            assert not operator.get(own).json()["pull_available"]
            assert operator.post(own_sync, json={"request_key": f"paused-{tag}"}).status_code == 409
            response = regulator.post(
                "/api/v1/sync/tasks",
                json={"operator_id": operator_id, "source": source, "request_key": tag},
            )
            assert response.status_code == 409
    finally:
        with SessionLocal.begin() as db:
            db.execute(delete(Station).where(Station.source == source))
            db.execute(delete(SyncTask).where(SyncTask.source == source))
            db.execute(
                delete(ChargingInterface).where(
                    ChargingInterface.operator_id.in_([operator_id, other_id])
                )
            )


def test_migrated_pull_is_scoped_and_never_enables_sync(accounts, business_login, monkeypatch):
    names, password, station_ids = accounts
    monkeypatch.setattr(settings, "charging_integration", None)
    own = "/api/v1/charging-interfaces/me"
    source = "customer-" + secrets.token_hex(6)
    with SessionLocal.begin() as db:
        station, other = [db.get(Station, sid) for sid in station_ids]
        operator_id = station.operator_id
        station.source = other.source = source
        db.add(
            ChargingPullHistory(
                operator_id=operator_id,
                source=source,
                service_origin="http://previous.example.test:8080",
                client_operator_id="CLIENT001",
                upstream_operator_id="UPSTRM001",
                last_success_at=now(),
            )
        )
        unit = Equipment(station_id=station.id, external_id="unit", name="设备", power_kw=60)
        db.add(unit)
        db.flush()
        unit_id = unit.id
        db.add_all([Connector(equipment_id=unit_id, external_id=name) for name in ("a", "b")])
    try:
        with TestClient(app) as client, TestClient(app) as another:
            login = business_login(client, names[0], password)
            business_login(another, names[1], password)
            assert another.get(own).json()["previous_pull"] is None
            reason = client.get("/api/v1/sync/tasks/me").json()["unavailable_reason"]
            assert "台账已迁入" in reason and "完整接口地址" in reason and "四项凭据" in reason
            assert "台账已迁入" not in another.get("/api/v1/sync/tasks/me").text
            result = client.get(own).json()
            assert result["interface"] is None and result["last_success_at"] is None
            assert not result["pull_available"]
            previous = result["previous_pull"]
            assert previous["service_origin"] == "http://previous.example.test:8080"
            assert previous["last_success_at"] and "source" not in previous
            incomplete = client.post(
                own,
                headers={"x-csrf-token": login.json()["csrf_token"]},
                json={
                    "version": 0,
                    "client_operator_id": "CLIENT001",
                    "upstream_operator_id": "UPSTRM001",
                    "contact_phone": "0591-00000000",
                    "contact_name": "联调人员",
                },
            )
            assert incomplete.status_code == 422
            assert previous["inventory"] == {
                "stations": 1,
                "equipment": 1,
                "connectors": 2,
                "districts": ["测试"],
            }
            sync = client.post(
                "/api/v1/sync/tasks/me",
                headers={"x-csrf-token": login.json()["csrf_token"]},
                json={"request_key": secrets.token_hex(8)},
            )
            assert sync.status_code == 409
            assert sync.json()["detail"] == reason
            with SessionLocal.begin() as db:
                db.get(Station, station_ids[0]).source = "unrelated"
            assert client.get(own).json()["previous_pull"]["inventory"]["stations"] == 0
            with SessionLocal.begin() as db:
                db.scalar(select(User).where(User.username == names[0])).allowed_districts = [
                    "测试"
                ]
            assert client.get(own).json()["previous_pull"]["inventory"] is None
    finally:
        with SessionLocal.begin() as db:
            db.execute(delete(Connector).where(Connector.equipment_id == unit_id))
            db.execute(delete(Equipment).where(Equipment.id == unit_id))
            db.delete(db.get(ChargingPullHistory, operator_id))
