from datetime import datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from sqlalchemy import delete
from test_business_exports import login

from app.db import SessionLocal
from app.models import ChargingOrder, Connector, EnergyRecord, Equipment, Station


def test_monitoring_and_daily_ranking_remain_scoped_and_preserve_unknowns(accounts):
    names, password, sids = accounts
    today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
    eids = []
    with SessionLocal.begin() as db:
        for index, sid in enumerate(sids):
            db.get(Station, sid).station_type = "charging"
            db.get(Station, sid).status = "operating"
            equipment = Equipment(
                station_id=sid,
                external_id="view-device",
                name="=monitor-device",
                power_kw=Decimal(30),
            )
            db.add(equipment)
            db.flush()
            eids.append(equipment.id)
            db.add(Connector(equipment_id=equipment.id, external_id="c1", status="charging"))
            db.add(
                EnergyRecord(
                    station_id=sid,
                    source="test-views",
                    external_id=f"view-{sid}-prior",
                    day=today - timedelta(days=1),
                    kwh=Decimal(10) + index,
                )
            )
            db.add(
                EnergyRecord(
                    station_id=sid,
                    source="second-source",
                    external_id=f"view-{sid}-second",
                    day=today - timedelta(days=1),
                    kwh=Decimal(0),
                )
            )
    try:
        client = login(names[0], password)
        view = client.get("/api/v1/page-views/monitoring")
        assert view.status_code == 200, view.text
        data = view.json()
        assert (
            data["total"] == 1 and data["station_count"] == 1 and data["states"] == {"charging": 1}
        )
        assert data["items"][0]["station_id"] == sids[0] and data["station_types"]["charging"] == 1
        company = client.get("/api/v1/companies").json()["items"]
        assert len(company) == 1
        assert company[0]["station_count"] == 1 and company[0]["equipment_count"] == 1
        absent = client.get("/api/v1/page-views/monitoring?element=electrical").json()
        assert absent["items"] == [] and absent["electrical_count"] is None
        csv = client.get("/api/v1/page-views/monitoring/export")
        assert csv.status_code == 200 and "'=monitor-device" in csv.content.decode("utf-8-sig")
        rank = client.get("/api/v1/page-views/station-ranking").json()
        assert rank["total"] == 2 and rank["items"][0]["yesterday_kwh"] == "10.000000"
        assert rank["items"][0]["today_kwh"] is None
        assert rank["items"][1]["yesterday_kwh"] == "0.000000"
        daily = client.get(
            "/api/v1/page-views/daily-energy",
            params={"start_date": str(today - timedelta(days=1)), "end_date": str(today)},
        )
        assert daily.status_code == 200, daily.text
        rows = daily.json()["items"]
        # One row per day across sources (prototype I5YBLIrIc); a named source narrows it.
        assert [r["day"] for r in rows] == [str(today - timedelta(days=1))]
        assert rows[0]["subsidy_amount"] is None and rows[0]["source"] == ""
        second = client.get(
            "/api/v1/page-views/daily-energy",
            params={
                "start_date": str(today - timedelta(days=1)),
                "end_date": str(today),
                "source": "second-source",
            },
        ).json()["items"]
        assert [(r["source"], r["kwh"]) for r in second] == [("second-source", "0.000000")]
        assert (
            client.get(
                "/api/v1/page-views/daily-energy?start_date=2026-11-21&end_date=2026-11-20"
            ).status_code
            == 422
        )
        assert client.get("/api/v1/page-views/monitoring?page_size=101").status_code == 422
        assert client.get("/api/v1/page-views/unknown").status_code in (403, 404)
    finally:
        with SessionLocal.begin() as db:
            db.execute(delete(EnergyRecord).where(EnergyRecord.station_id.in_(sids)))
            db.execute(delete(Connector).where(Connector.equipment_id.in_(eids)))
            db.execute(delete(Equipment).where(Equipment.id.in_(eids)))


def test_station_application_exact_filter_is_intersected_with_operator_scope(accounts):
    names, password, sids = accounts
    client = login(names[0], password)
    # Operating state is not needed for access drafts.
    csrf = client.get("/api/v1/auth/me").json()["csrf_token"]
    created = client.post(
        "/api/v1/applications",
        headers={"x-csrf-token": csrf},
        json={"station_id": sids[0], "kind": "access", "payload": {}},
    )
    assert created.status_code == 201, created.text
    own = client.get("/api/v1/applications", params={"station_id": sids[0]}).json()
    assert [row["id"] for row in own["items"]] == [created.json()["id"]]
    assert client.get("/api/v1/applications", params={"station_id": sids[1]}).json()["items"] == []
    assert client.get("/api/v1/applications?station_id=0").status_code == 422


def test_ranking_falls_back_to_completed_orders_only_for_days_without_records(accounts):
    names, password, sids = accounts
    zone = ZoneInfo("Asia/Shanghai")
    today = datetime.now(zone).date()
    yesterday = today - timedelta(days=1)
    noon = datetime.combine(today, datetime.min.time(), zone) + timedelta(hours=1)
    with SessionLocal.begin() as db:
        station = db.get(Station, sids[0])
        db.add(
            EnergyRecord(
                station_id=sids[0],
                source=station.source,
                external_id=f"rank-{sids[0]}-prior",
                day=yesterday,
                kwh=Decimal(10),
            )
        )
        for key, started, status, kwh in [
            ("t1", noon, "completed", "3.5"),
            ("t2", noon + timedelta(minutes=30), "completed", "1.5"),
            ("t3", noon, "charging", "9"),
            # Yesterday already has an independent record, so its orders are not added.
            ("y1", noon - timedelta(days=1), "completed", "7"),
        ]:
            db.add(
                ChargingOrder(
                    station_id=sids[0],
                    operator_id=station.operator_id,
                    source=station.source,
                    external_id=f"rank-{sids[0]}-{key}",
                    status=status,
                    started_at=started,
                    ended_at=started + timedelta(minutes=20) if status == "completed" else None,
                    duration_seconds=1200 if status == "completed" else None,
                    kwh=Decimal(kwh),
                    source_updated_at=started,
                )
            )
    try:
        client = login(names[0], password)
        rank = client.get("/api/v1/page-views/station-ranking").json()
        row = next(item for item in rank["items"] if item["station_id"] == sids[0])
        assert row["yesterday_kwh"] == "10.000000"
        assert row["today_kwh"] == "5.000000"
        assert row["from_orders"] is True
        other = login(names[1], password).get("/api/v1/page-views/station-ranking").json()
        assert all(item["station_id"] != sids[0] for item in other["items"])
    finally:
        with SessionLocal.begin() as db:
            db.execute(delete(ChargingOrder).where(ChargingOrder.station_id == sids[0]))
            db.execute(delete(EnergyRecord).where(EnergyRecord.station_id == sids[0]))


def test_ranking_cross_midnight_and_order_energy_is_a_fallback(accounts):
    from app.charging_push_data import order_energy_source

    names, password, sids = accounts
    sid = sids[0]
    zone = ZoneInfo("Asia/Shanghai")
    today = datetime.now(zone).date()
    midnight = datetime.combine(today, datetime.min.time(), zone)
    yesterday = today - timedelta(days=1)
    dates = {"start_date": str(yesterday), "end_date": str(today)}
    with SessionLocal.begin() as db:
        station = db.get(Station, sid)
        source = order_energy_source(station.source)
        db.add(
            ChargingOrder(
                station_id=sid,
                operator_id=station.operator_id,
                source=station.source,
                external_id=f"night-{sid}",
                status="completed",
                kwh=Decimal("3.333333"),
                started_at=midnight - timedelta(minutes=10),
                ended_at=midnight,
                duration_seconds=600,
                source_updated_at=midnight,
            )
        )

    def add_energy(db, key, day, kwh, stream=source):
        db.add(
            EnergyRecord(
                station_id=sid,
                source=stream,
                external_id=f"night-{sid}-{key}",
                day=day,
                kwh=Decimal(kwh),
            )
        )

    try:
        client = login(names[0], password)
        ranking = "/api/v1/page-views/station-ranking"
        (row,) = client.get(ranking).json()["items"]
        assert row["today_kwh"] == "3.333333" and row["yesterday_kwh"] is None
        with SessionLocal.begin() as db:
            add_energy(db, "a", today, "3.333333")
            add_energy(db, "b", today, "1.000001")
        (row,) = client.get(ranking).json()["items"]
        assert (
            row["from_orders"] and row["today_kwh"] == "4.333334" and row["yesterday_kwh"] is None
        )
        data = client.get("/api/v1/statistics", params=dates).json()
        assert data["coverage"]["duplicate_records"] == 0
        assert data["total_kwh"] == "4.333334"
        with SessionLocal.begin() as db:
            add_energy(db, "c", today, "5", "meter")
            add_energy(db, "d", yesterday, "0.111111")
        data = client.get("/api/v1/statistics", params=dates).json()
        assert data["total_kwh"] == data["ranking"][0]["kwh"] == "5.111111"
        assert client.get("/api/v1/dashboard").json()["energy_total"] == "5.111111"
        rows = client.get(ranking).json()["items"]
        assert len(rows) == 2
        assert {row["source"]: row["today_kwh"] for row in rows} == {
            source: None,
            "meter": "5.000000",
        }
        daily = "/api/v1/page-views/daily-energy"
        assert client.get(daily, params=dates).json()["items"][0]["kwh"] == "5.000000"
        by_source = client.get(daily, params={**dates, "source": source})
        assert by_source.json()["items"][0]["kwh"] == "4.333334"
    finally:
        with SessionLocal.begin() as db:
            db.execute(delete(EnergyRecord).where(EnergyRecord.station_id == sid))
