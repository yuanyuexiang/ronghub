"""建站统计、利用率统计、充电时段统计 (prototype UcZqdnYOi, 5V43GjU5J, LBxMmsc6o)."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import delete, select
from test_order_summary import login, record

from app import orders
from app.db import SessionLocal
from app.models import ApprovalAction, ChargingOrder, Station, StationApplication, User

DAY = datetime(2026, 11, 10, 1, 0, tzinfo=UTC)  # 09:00 Beijing


def test_construction_utilization_and_hours_are_scoped_and_dated(accounts):
    names, password, sids = accounts
    with SessionLocal.begin() as db:
        owner = db.scalar(select(User).where(User.username == names[0]))
        own = db.get(Station, sids[0])
        own.district, own.connectors, own.power_kw, own.status = (
            "建站区",
            2,
            Decimal(120),
            "operating",
        )
        own.source_first_connected_at = None
        app = StationApplication(
            station_id=own.id,
            operator_id=owner.operator_id,
            applicant_id=owner.id,
            kind="access",
            status="approved",
            payload={},
        )
        db.add(app)
        db.flush()
        aid = app.id
        # Approved 2026-10-31 20:00 UTC = 2026-11-01 Beijing: November stock, not October.
        db.add(
            ApprovalAction(
                application_id=aid,
                actor_id=owner.id,
                action="approve",
                created_at=datetime(2026, 10, 31, 20, 0, tzinfo=UTC),
            )
        )
        orders.ingest(
            db,
            "test",
            own.operator_id,
            own,
            [
                record(
                    "a",
                    started_at=DAY,
                    ended_at=DAY + timedelta(hours=1),
                    duration_seconds=3600,
                    kwh="10",
                ),
                record(
                    "b",
                    started_at=DAY + timedelta(minutes=20),
                    ended_at=DAY + timedelta(hours=2),
                    duration_seconds=3600,
                    kwh="5.5",
                ),
                record(
                    "open",
                    status="charging",
                    started_at=DAY,
                    ended_at=None,
                    duration_seconds=None,
                    kwh=None,
                ),
            ],
            is_demo=True,
        )
    try:
        client = login(names[0], password)
        base = "/api/v1/statistics"
        built = client.get(
            f"{base}/construction",
            params={"period_date": "2026-11-15", "dimension": "district", "district": "建站区"},
        ).json()
        assert built["period_end"] == "2026-11-30" and built["previous_end"] == "2026-10-31"
        row = built["rows"][0]
        assert (row["name"], row["rank"], row["stations"], row["power_kw"]) == (
            "建站区",
            1,
            1,
            "120.00",
        )
        assert row["stations_mom_pct"] is None and row["stations_yoy_pct"] is None
        october = client.get(
            f"{base}/construction", params={"period_date": "2026-10-15", "district": "建站区"}
        ).json()
        assert [(r["stations"], r["power_kw"]) for r in october["rows"]] == [(0, "0.00")]
        assert (
            client.get(f"{base}/construction", params={"period_date": "2999-01-01"}).status_code
            == 422
        )
        hours = client.get(
            f"{base}/hourly",
            params={"start_date": "2026-11-10", "end_date": "2026-11-10", "station_id": sids[0]},
        ).json()["rows"]
        assert len(hours) == 24 and hours[9] == {"hour": 9, "kwh": "15.50", "orders": 2}
        assert hours[8]["orders"] == 0
        use = client.get(
            f"{base}/utilization",
            params={
                "start_date": "2026-11-10",
                "end_date": "2026-11-10",
                "granularity": "week",
                "station_id": sids[0],
                "district": "建站区",
            },
        ).json()["rows"]
        # 7200 busy seconds over 2 connectors x 86400 seconds.
        assert use == [
            {
                "period": "2026-11-10 至 2026-11-10",
                "district_pct": "4.17",
                "operator_pct": None,
                "station_pct": "4.17",
            }
        ]
        foreign = client.get(
            f"{base}/hourly",
            params={"start_date": "2026-11-10", "end_date": "2026-11-10", "station_id": sids[1]},
        ).json()["rows"]
        assert sum(r["orders"] for r in foreign) == 0
        assert (
            client.get(
                f"{base}/hourly",
                params={"start_date": date(2026, 12, 1), "end_date": date(2026, 11, 1)},
            ).status_code
            == 422
        )
    finally:
        with SessionLocal.begin() as db:
            db.execute(delete(ChargingOrder).where(ChargingOrder.station_id.in_(sids)))
            db.execute(delete(ApprovalAction).where(ApprovalAction.application_id == aid))
            db.execute(delete(StationApplication).where(StationApplication.id == aid))
