from datetime import date
from decimal import Decimal
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from app import sync
from app.charging_push_data import (
    Order,
    apply_order,
    connector_targets,
    order_energy_id,
    order_energy_source,
)
from app.customer_charging import ChargingSyncError
from app.db import SessionLocal
from app.models import (
    ChargingOrder,
    ChargingPushChannel,
    Connector,
    EnergyRecord,
    Equipment,
    Station,
)
from app.order_reconciliation import DETAIL_LIMIT, reconcile_orders

DAY = date(2025, 12, 23)


def order(key, kwh="0.123456", **changes):
    return Order.model_validate(
        {
            "OperatorID": "UPSTRM001",
            "ConnectorID": "gun",
            "StartChargeSeq": key,
            "StartTime": "2025-12-22 23:00:00",
            "EndTime": "2025-12-23 00:00:00",
            "Elect": kwh,
            "Money": "0.10",
            "Mobile": "private-mobile",
            **changes,
        }
    )


def ledger(db, station, gun="gun"):
    device = Equipment(station_id=station.id, external_id="device", name="device", power_kw=60)
    db.add(device)
    db.flush()
    db.add(Connector(equipment_id=device.id, external_id=gun))
    db.flush()
    channel = ChargingPushChannel(
        operator_id=station.operator_id,
        source=station.source,
        districts=[station.district],
        upstream_operator_id="UPSTRM001",
    )
    return channel, connector_targets(db, channel, [gun], lock=True)


def test_backfill_four_windows_cover_all_seconds_and_reject_incomplete_batches(monkeypatch):
    config = SimpleNamespace(upstream_operator_id="UPSTRM001")
    monkeypatch.setattr(sync, "sync_config", lambda *_: config)
    monkeypatch.setattr(sync, "order_scope", lambda *_: config)
    seen = []

    def query(method, params):
        assert method == "query_order_info"
        pair = params["QueryStartTime"], params["QueryEndTime"]
        seen.append(pair)
        return {"OrderInfos": [order(end, EndTime=end).model_dump() for end in pair]}

    client = SimpleNamespace(query=query)
    monkeypatch.setattr(sync, "ChargingClient", lambda *_: client)
    rows = sync.fetch_customer_orders("test", 1, None, DAY)
    assert seen == [
        (f"{DAY} 00:00:00", f"{DAY} 05:59:59"),
        (f"{DAY} 06:00:00", f"{DAY} 11:59:59"),
        (f"{DAY} 12:00:00", f"{DAY} 17:59:59"),
        (f"{DAY} 18:00:00", f"{DAY} 23:59:59"),
    ]
    assert len({item.StartChargeSeq for item in rows}) == len(rows) == 8
    for payload in [
        {"SuccStat": 1, "OrderInfos": []},
        {"OrderInfos": None},
        {"OrderInfos": [order("full").model_dump()] * 10_000},
        {"OrderInfos": [order("wrong-window", EndTime=f"{DAY} 06:00:00").model_dump()]},
    ]:
        client.query = lambda *_, data=payload: data
        with pytest.raises(ChargingSyncError):
            sync.fetch_customer_orders("test", 1, None, DAY)


def test_beijing_completion_day_duplicate_recovery_and_replay(accounts):
    with SessionLocal() as db:
        station = db.get(Station, accounts[2][0])
        channel, targets = ledger(db, station)
        first = order("private-midnight")
        final = order("private-final", "100.000001", EndTime="2025-12-23 23:59:59")
        for row in (
            order("prior", EndTime="2025-12-22 23:59:59"),
            first,
            order("next", EndTime="2025-12-24 00:00:00"),
        ):
            apply_order(db, channel, targets["gun"], row)
        db.expire_all()
        result, report = reconcile_orders(db, channel, targets, [first, final, final], DAY)
        assert result == {"orders": 3, "changed": 1}
        assert report == {
            "upstream_orders": 2,
            "local_orders": 2,
            "matched_orders": 2,
            "recovered_orders": 1,
            "duplicate_orders": 1,
            "difference_count": 0,
            "upstream_kwh": "100.123457",
            "local_kwh": "100.123457",
            "differences": [],
            "truncated": False,
        }
        result, repeated = reconcile_orders(db, channel, targets, [first, final, final], DAY)
        assert result == {"orders": 3, "changed": 0}
        assert repeated == {**report, "recovered_orders": 0}
        energy = db.scalars(
            select(EnergyRecord).where(
                EnergyRecord.station_id == station.id, EnergyRecord.day == DAY
            )
        ).all()
        assert len(energy) == 2 and sum(row.kwh for row in energy) == Decimal("100.123457")


def test_conflicts_are_reported_without_overwriting_or_disclosing_ids(accounts):
    with SessionLocal() as db:
        station = db.get(Station, accounts[2][0])
        channel, targets = ledger(db, station)
        for row in (
            order("private-1001", "2.01"),
            order("private-1002", "0.10"),
            order("private-1003", EndTime="2025-12-24 00:00:00"),
            order("private-1004", Money="12.34"),
        ):
            apply_order(db, channel, targets["gun"], row)
        rows = [
            order("private-1001", "2.010001"),
            order("private-1003"),
            order("private-1004"),
            order("private-1005", "120.111111"),
            order("private-1005", "120.111112"),
            order("private-1006", "3.000001"),
        ]
        result, report = reconcile_orders(db, channel, targets, rows, DAY)
        assert result == {"orders": 6, "changed": 1}
        assert report["upstream_orders"] == 5 and report["local_orders"] == 4
        assert report["upstream_kwh"] is None and report["local_kwh"] == "5.233457"
        assert report["matched_orders"] == report["duplicate_orders"] == 1
        assert report["difference_count"] == 5
        assert "private" not in str(report)
        issues = {item["order_hint"]: item for item in report["differences"]}
        assert issues["**1001"]["upstream_kwh"] == "2.010001"
        assert issues["**1001"]["local_kwh"] == "2.010000"
        assert issues["**1002"]["upstream_kwh"] is None
        assert "业务日" in issues["**1003"]["reason"]
        assert "金额" in issues["**1004"]["reason"]
        assert "冲突" in issues["**1005"]["reason"]
        assert issues["**1005"]["upstream_kwh"] is None
        local = db.scalars(
            select(ChargingOrder).where(ChargingOrder.station_id == station.id)
        ).all()
        assert len(local) == 5 and all(row.version == 1 for row in local)
        assert not any(row.external_id == "private-1005" for row in local)


def test_order_energy_discrepancy_repair_and_unrelated_meter_totals(accounts):
    with SessionLocal() as db:
        station = db.get(Station, accounts[2][0])
        channel, targets = ledger(db, station)
        rows = [order("first-1001"), order("second-1002")]
        for row in rows:
            apply_order(db, channel, targets["gun"], row)
        energies = db.scalars(
            select(EnergyRecord)
            .where(EnergyRecord.station_id == station.id)
            .order_by(EnergyRecord.id)
        ).all()
        energies[0].kwh = Decimal("7.61")
        db.delete(energies[1])
        for source in (order_energy_source(channel.source), "meter"):
            db.add(
                EnergyRecord(
                    station_id=station.id,
                    source=source,
                    day=DAY,
                    external_id=order_energy_id(channel.operator_id, "orphan"),
                    kwh=Decimal("5.20"),
                )
            )
        result, report = reconcile_orders(db, channel, targets, rows, DAY)
        assert result == {"orders": 2, "changed": 0}
        assert report["upstream_kwh"] == report["local_kwh"] == "0.246912"
        assert report["matched_orders"] == 1 and report["difference_count"] == 2
        assert "电量台账" in report["differences"][0]["reason"]
        assert "缺少对应完结订单" in report["differences"][1]["reason"]
        assert energies[0].kwh == Decimal("7.61")
        repaired = db.scalar(
            select(EnergyRecord.kwh).where(
                EnergyRecord.source == order_energy_source(channel.source),
                EnergyRecord.external_id == order_energy_id(channel.operator_id, "second-1002"),
            )
        )
        assert repaired == Decimal("0.123456")


def test_scoped_orders_ignore_other_operator_district_and_source(accounts):
    with SessionLocal() as db:
        station, foreign = [db.get(Station, sid) for sid in accounts[2]]
        channel, targets = ledger(db, station)
        second, other = ledger(db, foreign)
        apply_order(db, second, other["gun"], order("shared-id", "999"))
        for i, (source, district) in enumerate((("test", "未授权"), ("other", "测试"))):
            hidden = Station(
                source=source,
                district=district,
                operator_id=station.operator_id,
                external_id=station.external_id + str(i),
                name="其他",
                address="其他",
                power_kw=120,
                connectors=1,
            )
            db.add(hidden)
            db.flush()
            outside, guns = ledger(db, hidden)
            apply_order(db, outside, guns["gun"], order(f"hidden-{i}", "999"))
        _, report = reconcile_orders(db, channel, targets, [order("shared-id")], DAY)
        assert report["local_orders"] == report["upstream_orders"] == 1
        assert report["local_kwh"] == "0.123456" and report["difference_count"] == 0
        with pytest.raises(ChargingSyncError, match="绑定"):
            reconcile_orders(db, channel, targets, [order("hidden-0")], DAY)
        with pytest.raises(ChargingSyncError, match="绑定"):
            reconcile_orders(db, channel, targets, [order("other", OperatorID="UPSTRM002")], DAY)
        with pytest.raises(ChargingSyncError, match="格式"):
            reconcile_orders(
                db, channel, targets, [order("next", EndTime="2025-12-24 00:00:00")], DAY
            )


def test_bounded_details_keep_exact_total_and_unknown_local_energy(accounts):
    with SessionLocal() as db:
        station = db.get(Station, accounts[2][0])
        channel, targets = ledger(db, station)
        apply_order(db, channel, targets["gun"], order("missing-energy"))
        db.scalar(select(ChargingOrder).where(ChargingOrder.station_id == station.id)).kwh = None
        _, empty = reconcile_orders(db, channel, {}, [], DAY)
        assert empty["difference_count"] == 1
        assert empty["local_kwh"] is None and empty["upstream_kwh"] == "0.000000"
        rows = [
            order(f"private-{index:04d}", Money=amount)
            for index in range(DETAIL_LIMIT + 1)
            for amount in ("1", "2")
        ]
        _, report = reconcile_orders(db, channel, targets, rows, DAY)
        assert report["truncated"] and len(report["differences"]) == DETAIL_LIMIT
        assert report["difference_count"] == DETAIL_LIMIT + 2
        assert report["upstream_orders"] == report["duplicate_orders"] == DETAIL_LIMIT + 1
        assert report["upstream_kwh"] == format(Decimal("0.123456") * (DETAIL_LIMIT + 1), ".6f")
        assert report["recovered_orders"] == 0
