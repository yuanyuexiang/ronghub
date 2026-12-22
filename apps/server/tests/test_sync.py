import secrets
from datetime import timedelta

import pytest
from sqlalchemy import delete, func, select

from app.db import SessionLocal
from app.models import (
    AlertPeriodFact,
    ChargingOrder,
    Connector,
    Equipment,
    FaultEvent,
    HourlyEnergyRecord,
    Operator,
    RuntimeInterval,
    Station,
    SubsidyDeviceDay,
    SubsidyDeviceScope,
    SyncTask,
    now,
)
from app.sync import DemoAdapter, claim, enqueue, execute


@pytest.fixture()
def operator():
    with SessionLocal.begin() as db:
        op = Operator(name="sync-test-" + secrets.token_hex(8))
        db.add(op)
        db.flush()
        oid = op.id
    yield oid
    with SessionLocal.begin() as db:
        stations = select(Station.id).where(Station.operator_id == oid)
        equipment = select(Equipment.id).where(Equipment.station_id.in_(stations))
        db.execute(delete(AlertPeriodFact).where(AlertPeriodFact.operator_id == oid))
        db.execute(delete(SubsidyDeviceDay).where(SubsidyDeviceDay.operator_id == oid))
        db.execute(delete(SubsidyDeviceScope).where(SubsidyDeviceScope.operator_id == oid))
        db.execute(delete(Connector).where(Connector.equipment_id.in_(equipment)))
        db.execute(delete(Equipment).where(Equipment.station_id.in_(stations)))
        db.execute(delete(RuntimeInterval).where(RuntimeInterval.operator_id == oid))
        db.execute(delete(FaultEvent).where(FaultEvent.operator_id == oid))
        db.execute(delete(HourlyEnergyRecord).where(HourlyEnergyRecord.operator_id == oid))
        db.execute(delete(ChargingOrder).where(ChargingOrder.operator_id == oid))
        db.execute(delete(Station).where(Station.operator_id == oid))
        db.execute(delete(SyncTask).where(SyncTask.operator_id == oid))
        db.execute(delete(Operator).where(Operator.id == oid))


def test_idempotency_and_preserve_business_status(operator):
    key = secrets.token_hex(10)
    with SessionLocal.begin() as db:
        task = enqueue(db, operator, key)
        tid = task.id
        assert enqueue(db, operator, key).id == tid
    first = claim(tid)
    assert first[0] == tid
    assert execute(first)
    with SessionLocal.begin() as db:
        station = db.scalar(select(Station).where(Station.operator_id == operator))
        station.status = "operating"
        assert db.get(SyncTask, tid).status == "succeeded"
        next_tid = enqueue(db, operator, secrets.token_hex(10)).id
    assert execute(claim(next_tid))
    with SessionLocal() as db:
        assert (
            db.scalar(
                select(func.count()).select_from(Station).where(Station.operator_id == operator)
            )
            == 1
        )
        station = db.scalar(select(Station).where(Station.operator_id == operator))
        assert station.status == "operating"
        assert (
            len(list(db.scalars(select(Equipment).where(Equipment.station_id == station.id)))) == 1
        )
        eid = db.scalar(select(Equipment.id).where(Equipment.station_id == station.id))
        assert (
            db.scalar(
                select(func.count()).select_from(Connector).where(Connector.equipment_id == eid)
            )
            == 2
        )


def test_customer_inventory_binding_checkpoint_and_recovery(operator, monkeypatch):
    from app.config import ChargingIntegration, settings
    from app.customer_charging import ChargingSyncError, StationPull
    from app.sync import enqueue_once

    config = ChargingIntegration.model_validate(
        {
            "channel": "test",
            "base_url": "https://charging.example.test",
            "client_operator_id": "CLIENT001",
            "upstream_operator_id": "UPSTRM001",
            "local_operator_id": operator,
            "area_codes": {"350102": "鼓楼区"},
            "operator_secret": "test",
            "sig_secret": "test",
            "data_secret": "0123456789ABCDEF",
            "data_iv": "FEDCBA9876543210",
        }
    )
    monkeypatch.setattr(settings, "charging_integration", config)
    record = {
        "external_id": "station-1",
        "name": "联调场站",
        "district": "鼓楼区",
        "address": "联调地址",
        "longitude": "119.1234567",
        "latitude": "26.1234567",
        "coordinate_system": "gcj02",
        "power_kw": "120",
        "equipment": [
            {
                "external_id": "device-1",
                "name": "直流桩",
                "power_kw": "120",
                "connectors": [{"external_id": "gun-1", "name": "充电枪", "status": "unknown"}],
            }
        ],
    }
    cursors = []
    batch = StationPull([record], excluded=1, invalid=0)

    def fetch(charging_config, client, since):
        assert charging_config is config
        assert client.config is config
        cursors.append(since)
        return batch

    monkeypatch.setattr("app.sync.pull_stations", fetch)

    def start():
        with SessionLocal.begin() as db:
            key = secrets.token_hex(8)
            task, created = enqueue_once(db, operator, key, source=config.source)
            assert created
            assert enqueue_once(db, operator, key, source=config.source) == (task, False)
            with pytest.raises(ChargingSyncError, match="已有同步任务"):
                enqueue_once(db, operator, secrets.token_hex(8), source=config.source)
            with pytest.raises(ChargingSyncError, match="绑定不一致"):
                enqueue_once(db, operator + 1, secrets.token_hex(8), source=config.source)
            return task.id

    first_id = start()
    assert execute(claim(first_id))
    with SessionLocal.begin() as db:
        first = db.get(SyncTask, first_id)
        cursor = first.source_cursor
        assert first.result == {
            "stations": 1,
            "stations_created": 1,
            "stations_updated": 0,
            "equipment": 1,
            "connectors": 1,
            "excluded": 1,
            "invalid": 0,
        }
        station = db.scalar(select(Station).where(Station.source == config.source))
        station_id = station.id
        station.status = "operating"
        connector = db.scalar(
            select(Connector).join(Equipment).where(Equipment.station_id == station_id)
        )
        connector.status = "charging"
        connector_id = connector.id
    batch.invalid = 1
    next_id = start()
    assert execute(claim(next_id))
    with SessionLocal() as db:
        replay = db.get(SyncTask, next_id)
        assert replay.source_cursor is None
        assert replay.result["stations_created"] == replay.result["stations_updated"] == 0
        assert db.get(Station, station_id).status == "operating"
        assert db.get(Station, station_id).connectors == 1
        assert db.get(Connector, connector_id).status == "charging"
        assert db.scalar(select(func.count(Station.id)).where(Station.source == config.source)) == 1
    assert cursors == [None, (cursor - timedelta(minutes=5)).replace(microsecond=0)]

    batch.invalid = 0
    record["address"] = "联调地址变更"
    changed_id = start()
    assert execute(claim(changed_id))
    with SessionLocal() as db:
        result = db.get(SyncTask, changed_id).result
        assert result["stations_created"] == 0
        assert result["stations_updated"] == 1
        assert db.get(Station, station_id).address == record["address"]

    # An omitted device stays on the ledger and doesn't change station totals.
    record.update(equipment=[], power_kw="0")
    partial_id = start()
    assert execute(claim(partial_id))
    with SessionLocal() as db:
        assert db.get(SyncTask, partial_id).result["stations_updated"] == 0
        assert db.get(Station, station_id).connectors == 1

    def bad_signature(*args):
        raise ChargingSyncError("signature")

    monkeypatch.setattr("app.sync.pull_stations", bad_signature)
    failure_id = start()
    assert not execute(claim(failure_id))
    with SessionLocal() as db:
        failure = db.get(SyncTask, failure_id)
        assert failure.status == "failed"
        assert failure.attempts == 1
        assert "签名校验失败" in failure.error
        assert failure.source_cursor is None


def test_retry_and_expired_lease_recovery(operator):
    class Broken:
        def fetch(self, operator_id):
            raise TimeoutError("sensitive upstream detail must not persist")

    with SessionLocal.begin() as db:
        tid = enqueue(db, operator, secrets.token_hex(10)).id
    assert not execute(claim(tid), Broken())
    with SessionLocal.begin() as db:
        t = db.get(SyncTask, tid)
        assert t.status == "retry" and "sensitive" not in t.error
        t.available_at = now() - timedelta(seconds=1)
    old = claim(tid)
    with SessionLocal.begin() as db:
        db.get(SyncTask, tid).lease_until = now() - timedelta(seconds=1)
    new = claim(tid)
    assert old[1] != new[1]
    assert not execute(old, DemoAdapter())
    assert execute(new, DemoAdapter())
    with SessionLocal() as db:
        assert db.get(SyncTask, tid).attempts == 3
        assert db.get(SyncTask, tid).status == "succeeded"


def test_lease_renewal_rejects_expired_and_previous_owner(operator):
    from app.sync import renew

    with SessionLocal.begin() as db:
        tid = enqueue(db, operator, secrets.token_hex(8)).id
    claimed = claim(tid)
    assert renew(tid, claimed[1])
    assert not renew(tid, "wrong-owner")
    with SessionLocal.begin() as db:
        db.get(SyncTask, tid).lease_until = now() - timedelta(seconds=1)
    assert not renew(tid, claimed[1])
    replacement = claim(tid)
    assert replacement[1] != claimed[1]
    assert not renew(tid, claimed[1])
    assert renew(tid, replacement[1])
    assert execute(replacement)
    assert not renew(tid, replacement[1])


def test_heartbeat_keeps_fetch_alive_beyond_initial_lease(operator, monkeypatch):
    import time

    from app import sync

    with SessionLocal.begin() as db:
        tid = enqueue(db, operator, secrets.token_hex(8)).id
    claimed = claim(tid)
    with SessionLocal.begin() as db:
        db.get(SyncTask, tid).lease_until = now() + timedelta(seconds=0.2)
    heartbeat = sync.lease_heartbeat
    monkeypatch.setattr(
        sync, "lease_heartbeat", lambda tid, token: heartbeat(tid, token, interval=0.02)
    )

    class SlowAdapter:
        def fetch(self, oid):
            time.sleep(0.35)
            return DemoAdapter().fetch(oid)

    assert execute(claimed, SlowAdapter())
    with SessionLocal() as db:
        task = db.get(SyncTask, tid)
        assert task.status == "succeeded" and task.lease_owner is None


def test_source_coordinate_validation_and_omission_preservation(operator):
    from app import location
    from app.sync import ingest

    record = DemoAdapter().fetch(operator)[0]
    with SessionLocal.begin() as db:
        ingest(db, "demo", operator, [record])
        station = db.scalar(select(Station).where(Station.operator_id == operator))
        assert station.coordinate_system == "wgs84" and station.location_is_demo
        original = station.longitude
        omitted = {
            key: value
            for key, value in record.items()
            if key
            not in {
                "longitude",
                "latitude",
                "coordinate_system",
                "location_is_demo",
                "usage_type",
                "construction_site",
                "site_state",
                "source_sync_state",
                "source_first_connected_at",
            }
        }
        ingest(db, "demo", operator, [omitted])
        db.refresh(station)
        assert station.longitude == original
        assert station.usage_type == "public" and station.site_state == "normal"
        cleared = {**record, "longitude": None, "latitude": None, "coordinate_system": "unknown"}
        ingest(db, "demo", operator, [cleared])
        db.refresh(station)
        assert station.longitude is None and station.latitude is None
    for patch in [
        {"longitude": "NaN"},
        {"latitude": "91"},
        {"coordinate_system": "guessed"},
        {"longitude": None},
    ]:
        with pytest.raises(ValueError):
            location.values({**record, **patch})
    with pytest.raises(ValueError):
        location.values({"longitude": "119"})
