import secrets
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select
from test_station_status_pull import integration

from app.config import settings
from app.customer_charging import BEIJING, ChargingSyncError, StationPull
from app.db import SessionLocal
from app.main import app
from app.models import (
    ChargingPushChannel,
    Connector,
    Equipment,
    Operator,
    Station,
    SyncSchedule,
    SyncTask,
    now,
)
from app.sync import claim, execute
from app.sync_schedule import ScheduleInput, enqueue_due, set_schedule

BASE = "/api/v1/sync"


@pytest.fixture()
def pilot(accounts, staff, business_login, monkeypatch):
    sid = accounts[2][0]
    with SessionLocal.begin() as db:
        station = db.get(Station, sid)
        config = integration(station.operator_id)
        station.source = config.source
        station.district = "鼓楼区"
        station.name = "测-" + secrets.token_hex(6)
        station.connectors = 3
        device = Equipment(station_id=sid, external_id="E", name="device", power_kw=20)
        db.add(device)
        db.flush()
        for i, (status, stamp) in enumerate(
            [("charging", now() - timedelta(minutes=10)), ("unknown", None), ("available", now())]
        ):
            db.add(
                Connector(
                    equipment_id=device.id,
                    external_id=f"C{i}",
                    status=status,
                    source_observed_at=stamp,
                )
            )
    monkeypatch.setattr(settings, "charging_integration", config)
    clients = []
    try:
        for name in [*staff[0], accounts[0][0]]:
            c = TestClient(app, client=(secrets.token_hex(8), 1))
            c.headers["x-csrf-token"] = business_login(c, name, accounts[1]).json()["csrf_token"]
            clients.append(c)
        yield config, station, clients
    finally:
        for c in clients:
            c.close()
        with SessionLocal.begin() as db:
            db.execute(delete(SyncTask).where(SyncTask.source == config.source))
            db.execute(
                delete(ChargingPushChannel).where(
                    ChargingPushChannel.operator_id == station.operator_id
                )
            )
            db.execute(delete(Connector).where(Connector.equipment_id == device.id))
            db.execute(delete(Equipment).where(Equipment.id == device.id))


def inputs(config):
    return {"operator_id": config.local_operator_id, "source": config.source}


def options(config, **values):
    return {
        **inputs(config),
        "inventory_minutes": 5,
        "status_minutes": 1,
        "orders_daily": False,
        **values,
    }


def tasks(config):
    with SessionLocal() as db:
        return db.scalars(
            select(SyncTask).where(SyncTask.source == config.source).order_by(SyncTask.id)
        ).all()


def test_quality_scope_and_stale_views(pilot, monkeypatch):
    config, station, (admin, association, operator) = pilot
    for c in (association, operator):
        assert c.get(BASE + "/quality", params=inputs(config)).status_code == 403
        assert c.put(BASE + "/schedule", json=options(config)).status_code == 403
    with monkeypatch.context() as patch:
        patch.setattr("app.scopes.districts", lambda user: ["鼓楼区"])
        assert admin.get(BASE + "/quality", params=inputs(config)).status_code == 403
        assert admin.put(BASE + "/schedule", json=options(config)).status_code == 403
    with monkeypatch.context() as patch:
        patch.setattr("app.authorization.permissions", lambda db, user: {"sync.read"})
        assert admin.put(BASE + "/schedule", json=options(config)).status_code == 403
    assert admin.put(BASE + "/schedule", json=options(config, source="demo")).status_code == 409
    assert admin.put(BASE + "/schedule", json=options(config, orders_daily=True)).status_code == 409
    assert (
        admin.get(BASE + "/quality", params={**inputs(config), "source": "wrong"}).status_code
        == 409
    )
    for key, value in [
        ("inventory_minutes", 4),
        ("status_minutes", -1),
        ("status_minutes", True),
        ("orders_daily", 1),
        ("inventory_minutes", 1441),
    ]:
        assert (
            admin.put(BASE + "/schedule", json=options(config, **{key: value})).status_code == 422
        )
    res = admin.get(BASE + "/quality", params=inputs(config))
    assert res.status_code == 200 and res.headers["cache-control"] == "no-store"
    data = res.json()
    assert not any(data["schedule"].values()) and not data["orders_available"]
    assert (data["stations"], data["connectors"], data["missing"], data["stale"]) == (1, 3, 1, 1)
    uri = f"/api/v1/stations/{station.id}"
    view = admin.get(uri + "?include_connector_snapshot=true").json()["connector_snapshot"]
    assert (view["available"], view["charging"], view["other"]) == (1, 0, 2)
    items = admin.get(uri + "/equipment").json()["items"][0]["connectors"]
    assert [x["status"] for x in items] == ["unknown", "unknown", "available"]
    filtered = admin.get(uri + "/equipment/query?connector_status=unknown").json()
    assert filtered["matching_connector_count"] == 2
    monitor = admin.get("/api/v1/page-views/monitoring", params={"q": station.name}).json()
    assert monitor["states"] == {"unknown": 2, "available": 1}
    assert [x["state"] for x in monitor["items"]] == ["unknown", "unknown", "available"]
    mapped = admin.get("/api/v1/map/stations", params={"q": station.name, "location": "all"})
    assert mapped.json()["items"][0]["runtime_state"] == "available"
    with SessionLocal() as db:
        assert (
            db.scalar(select(Connector.status).where(Connector.id == items[0]["id"])) == "charging"
        )


def test_schedule_concurrent_sweeps_retry_cursor_and_stop(pilot, monkeypatch):
    config, station, (admin, *_) = pilot
    enqueue_due()
    assert not tasks(config)
    cursor = now() - timedelta(days=1)
    with SessionLocal.begin() as db:
        db.add(
            SyncTask(
                **inputs(config),
                request_key="prior000",
                status="succeeded",
                source_cursor=cursor,
                completed_at=cursor,
            )
        )
    resp = admin.put(BASE + "/schedule", json=options(config))
    assert resp.status_code == 200, resp.text
    at = now()
    with ThreadPoolExecutor(2) as pool:
        list(pool.map(enqueue_due, [at, at]))
    _, inventory = tasks(config)
    assert inventory.purpose == "inventory" and inventory.pull_trigger == "scheduled"
    calls = []

    def fetch(cfg, client, since):
        calls.append(since)
        if len(calls) == 1:
            raise ChargingSyncError("busy")
        return StationPull([], 0, 0)

    monkeypatch.setattr("app.sync.pull_stations", fetch)
    assert not execute(claim(inventory.id))
    enqueue_due(at)
    assert len(tasks(config)) == 2
    with SessionLocal.begin() as db:
        task = db.get(SyncTask, inventory.id)
        assert task.status == "retry"
        task.available_at = now()
    assert execute(claim(inventory.id))
    assert calls == [(cursor - timedelta(minutes=5)).replace(microsecond=0)] * 2
    enqueue_due(at)
    previous, completed, status = tasks(config)
    assert status.purpose == "status" and completed.source_cursor is None
    assert completed.ledger_stations == 1 and previous.source_cursor == cursor
    assert admin.get(BASE + "/quality", params=inputs(config)).json()["pending"] == 1
    assert admin.put(BASE + "/schedule", json=options(config, status_minutes=0)).status_code == 200
    monkeypatch.setattr("app.sync.fetch_customer_status", lambda *a: pytest.fail("disabled"))
    assert not execute(claim(status.id))
    assert admin.get(BASE + "/quality", params=inputs(config)).json()["failed_24h"] == 1
    enqueue_due(at + timedelta(minutes=4))
    assert len(tasks(config)) == 3
    with SessionLocal.begin() as db:
        db.get(Operator, station.operator_id).enabled = False
    enqueue_due(at + timedelta(minutes=6))
    assert len(tasks(config)) == 3
    with SessionLocal.begin() as db:
        db.get(Operator, station.operator_id).enabled = True
    enqueue_due(at + timedelta(minutes=6))
    assert tasks(config)[-1].purpose == "inventory" and len(tasks(config)) == 4


def test_manual_status_task_filter_and_request_isolation(pilot, monkeypatch):
    config, _station, (admin, *_) = pilot
    payload = {**inputs(config), "request_key": "status-query", "purpose": "status"}
    url = BASE + "/tasks"
    for bad in ({"source": "demo"}, {"force_full": True}):
        assert admin.post(url, json={**payload, **bad}).status_code == 409
    task = admin.post(url, json=payload)
    assert task.status_code == 202
    assert admin.post(url, json=payload).json() == task.json()
    assert admin.post(url, json={**payload, "purpose": "inventory"}).status_code == 409
    monkeypatch.setattr("app.sync.ChargingClient.query", lambda *args: {"StationStatusInfos": []})
    assert execute(claim(task.json()["id"]))
    result = admin.get(url, params={"purpose": "status", "request_key": "status-query"}).json()[
        "items"
    ]
    assert result[0]["result"]["missing"] == 3
    assert result[0]["trigger"] == "regulator"
    assert admin.get(BASE + "/quality", params=inputs(config)).json()["last_status_at"]
    assert not admin.get(url, params={"purpose": "orders", "request_key": "status-query"}).json()[
        "items"
    ]


def test_order_schedule_catches_up_after_restart_and_checks_grant(pilot, monkeypatch):
    config, station, (admin, *_) = pilot
    oid = station.operator_id
    start = datetime(2026, 1, 3, 0, 59, tzinfo=BEIJING)
    opts = ScheduleInput(
        **options(config, inventory_minutes=0, status_minutes=0, orders_daily=True)
    )
    with SessionLocal.begin() as db:
        db.add(
            ChargingPushChannel(
                **inputs(config),
                sender_id=secrets.token_hex(5)[:9],
                upstream_operator_id=config.upstream_operator_id,
                status="active",
                districts=["鼓楼区"],
                methods=["notification_orderInfo"],
                contact_name="test",
                contact_phone="test",
            )
        )
        set_schedule(db, opts, start)
    enqueue_due(start)
    assert not tasks(config)
    enqueue_due(start + timedelta(minutes=1))
    (task,) = tasks(config)
    assert task.query_day.isoformat() == "2026-01-02"
    monkeypatch.setattr("app.sync.ChargingClient.query", lambda *args: {"OrderInfos": []})
    assert execute(claim(task.id))
    assert (
        admin.get(BASE + "/quality", params=inputs(config)).json()["last_order_day"] == "2026-01-02"
    )
    enqueue_due(start + timedelta(hours=2))
    assert len(tasks(config)) == 1
    with SessionLocal.begin() as db:
        db.get(ChargingPushChannel, oid).status = "paused"
    later = start + timedelta(days=4)
    enqueue_due(later)
    assert len(tasks(config)) == 1
    with SessionLocal.begin() as db:
        db.get(ChargingPushChannel, oid).status = "active"
        set_schedule(db, opts, later)
        assert str(db.get(SyncSchedule, oid).order_day) == "2026-01-03"
    enqueue_due(later)
    assert str(tasks(config)[-1].query_day) == "2026-01-03"


def test_two_operators_can_schedule_independently_and_pause_one(pilot, accounts, monkeypatch):
    from cryptography.fernet import Fernet
    from pydantic import SecretStr

    from app.charging_interfaces import policy_hash, seal
    from app.config import ChargingEndpoint
    from app.models import ChargingInterface

    first, _, (admin, *_) = pilot
    monkeypatch.setattr(
        settings, "charging_interface_key", SecretStr(Fernet.generate_key().decode())
    )
    second_station = accounts[2][1]
    with SessionLocal.begin() as db:
        oid = db.get(Station, second_station).operator_id
        second = integration(oid).model_copy(update={"base_url": "https://second.example.test/api"})
        endpoint = ChargingEndpoint(base_url=second.base_url, area_codes=second.area_codes)
        monkeypatch.setattr(settings, "charging_interface_endpoints", {second.channel: endpoint})
        db.add(
            ChargingInterface(
                operator_id=oid,
                version=3,
                status="approved",
                approved_source=second.source,
                client_operator_id=second.client_operator_id,
                upstream_operator_id=second.upstream_operator_id,
                service_origin="https://second.example.test",
                contact_name="test",
                contact_phone="test",
                submitted_at=now(),
                sealed_config=seal(second),
                policy_hash=policy_hash(second),
            )
        )
    try:
        assert (
            admin.put(BASE + "/schedule", json=options(first, operator_id=oid)).status_code == 409
        )
        for config in (first, second):
            assert (
                admin.put(BASE + "/schedule", json=options(config, inventory_minutes=0)).status_code
                == 200
            )
        at = now()
        enqueue_due(at)
        (task1,) = tasks(first)
        (task2,) = tasks(second)
        assert task1.operator_id != task2.operator_id and task2.config_version == 3
        with SessionLocal.begin() as db:
            db.get(ChargingInterface, oid).status = "paused"
        called = []

        def query(client, method, params):
            called.append(client.config.local_operator_id)
            return {"StationStatusInfos": []}

        monkeypatch.setattr("app.sync.ChargingClient.query", query)
        assert not execute(claim(task2.id))
        assert execute(claim(task1.id))
        assert called == [first.local_operator_id]
        enqueue_due(at + timedelta(minutes=1))
        assert len(tasks(first)) == 2 and len(tasks(second)) == 1
    finally:
        with SessionLocal.begin() as db:
            db.execute(delete(SyncTask).where(SyncTask.source == second.source))
            db.execute(delete(ChargingInterface).where(ChargingInterface.operator_id == oid))
