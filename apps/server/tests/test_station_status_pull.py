import secrets
from datetime import timedelta

import pytest
from sqlalchemy import delete, select

from app.config import ChargingIntegration, settings
from app.connector_freshness import effective_status
from app.customer_charging import ChargingClient, ChargingSyncError
from app.db import SessionLocal
from app.models import Connector, Equipment, Operator, Station, SyncTask, now
from app.station_status_pull import (
    StatusPull,
    _parse_batch,
    fetch_customer_status,
    import_customer_status,
)
from app.sync import claim, enqueue_once, execute


def integration(operator_id):
    return ChargingIntegration(
        channel="status-" + secrets.token_hex(6),
        base_url="https://provider.example.test/api",
        client_operator_id="CLIENT001",
        upstream_operator_id="UPSTRM001",
        local_operator_id=operator_id,
        area_codes={"350102": "鼓楼区"},
        operator_secret="test",
        sig_secret="test",
        data_secret="0123456789ABCDEF",
        data_iv="FEDCBA9876543210",
    )


@pytest.fixture()
def binding(monkeypatch):
    with SessionLocal.begin() as db:
        operators = [Operator(name="test-status-" + secrets.token_hex(8)) for _ in range(2)]
        db.add_all(operators)
        db.flush()
        ids = [op.id for op in operators]
    config = integration(ids[0])
    monkeypatch.setattr(settings, "charging_integration", config)
    yield config, ids[1]
    with SessionLocal.begin() as db:
        stations = select(Station.id).where(Station.operator_id.in_(ids))
        devices = select(Equipment.id).where(Equipment.station_id.in_(stations))
        db.execute(delete(Connector).where(Connector.equipment_id.in_(devices)))
        db.execute(delete(Equipment).where(Equipment.station_id.in_(stations)))
        db.execute(delete(Station).where(Station.operator_id.in_(ids)))
        db.execute(delete(SyncTask).where(SyncTask.operator_id.in_(ids)))
        db.execute(delete(Operator).where(Operator.id.in_(ids)))


def seed(db, config, key, **overrides):
    station = Station(
        **{
            "operator_id": config.local_operator_id,
            "source": config.source,
            "district": "鼓楼区",
            "source_sync_state": "active",
            "external_id": key,
            "name": "状态测试站",
            "address": "测试地址",
            **overrides,
        }
    )
    db.add(station)
    db.flush()
    device = Equipment(station_id=station.id, name="测试桩", external_id=key, power_kw=30)
    db.add(device)
    db.flush()
    gun = Connector(equipment_id=device.id, external_id=key + "-gun")
    db.add(gun)
    return gun


def sample(key, status=1, stamp=None):
    return {
        "ConnectorID": key + "-gun",
        "Status": status,
        "Time_stamp": int((stamp or now()).timestamp()),
    }


def row(key, *guns, **extra):
    return {"StationID": key, "ConnectorStatusInfos": list(guns), **extra}


def test_status_worker_batches_scoped_stations_and_retries_atomically(binding, monkeypatch):
    config, other = binding
    keys = [f"S{n}" for n in range(51)]
    with SessionLocal.begin() as db:
        guns = [seed(db, config, key) for key in keys]
        hidden = [
            seed(db, config, "other-tenant", operator_id=other),
            seed(db, config, "other-source", source=config.source + "-b"),
            seed(db, config, "other-area", district="台江区"),
            seed(db, config, "removed", source_sync_state="removed"),
        ]
        task, created = enqueue_once(
            db,
            config.local_operator_id,
            secrets.token_hex(8),
            source=config.source,
            purpose="status",
        )
        assert created
    calls = []
    codes = [0, 1, 2, 3, 4, 255]

    def query(client, method, payload):
        assert client.config is config and method == "query_station_status"
        assert payload == {"StationIDs": keys[:50] if len(calls) % 2 == 0 else keys[50:]}
        calls.append(payload)
        if len(calls) == 2:
            raise ChargingSyncError("busy")
        if len(calls) == 4:
            return {"StationStatusInfos": [row("S50", sample("S50"))]}
        return {
            "StationStatusInfos": [
                *[row(keys[i], sample(keys[i], code)) for i, code in enumerate(codes)],
                row("S6", sample("S7"), sample("unbound"), dict(sample("S6"), StationID="S7")),
                row("S7", sample("S7"), OperatorID="OTHER0001"),
                row("S8", sample("S8"), AreaCode="350103"),
                row("S9", dict(sample("S9"), OperatorID="OTHER0001")),
                row("S50", sample("S50", 255)),  # Not in this batch.
                row("other-tenant", sample("other-tenant")),
            ]
        }

    monkeypatch.setattr(ChargingClient, "query", query)
    assert not execute(claim(task.id))
    with SessionLocal.begin() as db:
        retry = db.get(SyncTask, task.id)
        assert retry.status == "retry"
        assert db.get(Connector, guns[0].id).source_observed_at is None
        retry.available_at = now() - timedelta(seconds=1)
    assert execute(claim(task.id))
    assert len(calls) == 4
    with SessionLocal() as db:
        saved = db.get(SyncTask, task.id)
        assert saved.status == "succeeded" and saved.source_cursor is None
        assert saved.result == {
            "stations": 51,
            "connectors": 51,
            "received": 7,
            "changed": 7,
            "stale": 0,
            "missing": 44,
            "excluded": 8,
        }
        assert [db.get(Connector, gun.id).status for gun in guns[:6]] == [
            "offline",
            "available",
            "occupied",
            "charging",
            "reserved",
            "fault",
        ]
        assert db.get(Connector, guns[-1].id).status == "available"
        for gun in [*hidden, *guns[6:10]]:
            assert db.get(Connector, gun.id).source_observed_at is None


def test_status_preserves_push_times_and_rechecks_scope(binding, monkeypatch):
    monkeypatch.setattr(settings, "charging_stale_minutes", 5)
    config, other = binding
    at = now().replace(microsecond=0)
    with SessionLocal.begin() as db:
        guns = [seed(db, config, key) for key in ("newer", "equal", "omitted", "stale", "moved")]
    payload = {
        "StationStatusInfos": [
            row("newer", sample("newer", 255, at - timedelta(seconds=10))),
            row("equal", sample("equal", 255, at)),
            row("stale", sample("stale", 3, at - timedelta(minutes=10))),
            row("moved", sample("moved")),
        ]
    }
    monkeypatch.setattr(ChargingClient, "query", lambda *_: payload)
    pulled = fetch_customer_status(config.source, config.local_operator_id, None)
    with SessionLocal.begin() as db:
        for gun in guns[:3]:
            current = db.get(Connector, gun.id)
            current.status = "available"
            current.source_observed_at = at
        moved = db.scalar(
            select(Station).where(Station.source == config.source, Station.external_id == "moved")
        )
        moved.district = "台江区"
    with SessionLocal.begin() as db:
        wrong = config.model_copy(update={"local_operator_id": other})
        with pytest.raises(ChargingSyncError, match="绑定"):
            import_customer_status(db, wrong, pulled)
        saved = import_customer_status(db, config, pulled)
        assert saved == {
            "stations": 5,
            "connectors": 5,
            "received": 3,
            "changed": 1,
            "stale": 1,
            "missing": 2,
            "excluded": 1,
        }
        assert import_customer_status(db, config, pulled)["changed"] == 0
        for gun in guns[:3]:
            current = db.get(Connector, gun.id)
            assert current.status == "available" and current.source_observed_at == at
        expired = db.get(Connector, guns[3].id)
        assert expired.source_observed_at == at - timedelta(minutes=10)
        assert effective_status(expired, at) == "unknown"
        assert db.get(Connector, guns[-1].id).source_observed_at is None


def test_status_disabled_or_empty_does_not_call_provider(binding, monkeypatch):
    config, other = binding
    monkeypatch.setattr(ChargingClient, "query", lambda *_: pytest.fail("unexpected request"))
    records = fetch_customer_status(config.source, config.local_operator_id, None)
    assert not records.stations
    with pytest.raises(ChargingSyncError, match="绑定"):
        fetch_customer_status(config.source, other, None)
    with SessionLocal.begin() as db:
        db.get(Operator, config.local_operator_id).enabled = False
    with pytest.raises(ChargingSyncError, match="绑定"):
        fetch_customer_status(config.source, config.local_operator_id, None)


def test_status_rejects_malformed_ambiguous_or_future_samples():
    config = integration(1)
    for rows in (
        None,
        [row("a", sample("a", True))],
        [row("a", sample("a", 99))],
        [row("a", sample("a", 1, now() + timedelta(hours=1)))],
        [row("a", {**sample("a"), "Time_stamp": int(now().timestamp()) * 1000})],
        [row("a", sample("a"), sample("a"))],
        [row("a"), row("a")],
    ):
        pull = StatusPull(config.source, 1, {"a": "鼓楼区"}, {"a-gun": ("a", 1)})
        with pytest.raises(ChargingSyncError, match="响应格式"):
            _parse_batch(config, pull, ["a"], {"StationStatusInfos": rows})
