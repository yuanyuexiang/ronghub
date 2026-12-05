"""Operator workbench figures (prototype a5f7lKByn): own scope only, capability-filtered."""

import secrets
from datetime import timedelta
from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.db import SessionLocal
from app.main import app
from app.models import ChargingOrder, Equipment, RoleProfile, Station, User, now


def test_overview_counts_only_the_operators_own_stations(accounts):
    names, password, stations = accounts
    own, other = stations
    tag = secrets.token_hex(6)
    profile_id = None
    with SessionLocal.begin() as db:
        for sid in stations:
            station = db.get(Station, sid)
            station.status, station.station_type = "operating", "charging"
        owners = {sid: db.get(Station, sid).operator_id for sid in stations}
        db.add_all(
            [
                Equipment(
                    station_id=own,
                    external_id=f"{tag}-dc",
                    name="dc",
                    power_kw=60,
                    equipment_type="dc",
                ),
                Equipment(
                    station_id=own,
                    external_id=f"{tag}-ac",
                    name="ac",
                    power_kw=7,
                    equipment_type="ac",
                ),
                Equipment(
                    station_id=other,
                    external_id=f"{tag}-x",
                    name="x",
                    power_kw=60,
                    equipment_type="dc",
                ),
            ]
        )
        for sid, owner, status, kwh in [
            (own, owners[own], "completed", "10.50"),
            (own, owners[own], "completed", "4.25"),
            (other, owners[other], "completed", "99"),
            (own, owners[other], "completed", "99"),
            (own, owners[own], "cancelled", None),
        ]:
            db.add(
                ChargingOrder(
                    station_id=sid,
                    operator_id=owner,
                    source="test",
                    external_id=f"{tag}-{secrets.token_hex(4)}",
                    status=status,
                    started_at=now() - timedelta(hours=2),
                    ended_at=now() - timedelta(minutes=30),
                    duration_seconds=5400,
                    kwh=Decimal(kwh) if kwh is not None else None,
                    source_updated_at=now(),
                    synced_at=now(),
                )
            )
    try:
        with TestClient(app, client=("overview-" + tag, 1)) as client:
            assert (
                client.post(
                    "/api/v1/auth/login", json={"username": names[0], "password": password}
                ).status_code
                == 200
            )
            body = client.get("/api/v1/dashboard/operator-overview").json()
            assert body["stations"] == {"accessed": 1, "starred": 0, "charging": 1, "swapping": 0}
            assert body["piles"] == {"total": 2, "dc": 1, "ac": 1}
            assert body["totals"]["charge_count"] == 2
            assert body["totals"]["energy_kwh"] == "14.75"
            assert body["totals"]["duration_hours"] == "3.0"
            assert body["access"] == {"applications": 0, "approved": 0, "approval_rate": None}
        # Without orders.read the totals are withheld rather than reported as zero.
        with SessionLocal.begin() as db:
            profile = RoleProfile(
                name="overview-" + tag, base_role="operator", permissions=["stations.read"]
            )
            db.add(profile)
            db.flush()
            profile_id = profile.id
            db.scalar(select(User).where(User.username == names[0])).role_profile_id = profile_id
        with TestClient(app, client=("overview-limited-" + tag, 1)) as client:
            client.post("/api/v1/auth/login", json={"username": names[0], "password": password})
            body = client.get("/api/v1/dashboard/operator-overview").json()
            assert body["stations"]["starred"] is None
            assert body["totals"]["charge_count"] is None
            assert body["totals"]["subsidy_yuan"] is None
            assert body["access"] is None
            assert body["notices"] == {
                "supervision": None,
                "review_results": None,
                "inspections": None,
                "hazards": None,
            }
    finally:
        with SessionLocal.begin() as db:
            db.execute(delete(Equipment).where(Equipment.external_id.like(f"{tag}-%")))
            if profile_id:
                db.scalar(select(User).where(User.username == names[0])).role_profile_id = None
                db.execute(delete(RoleProfile).where(RoleProfile.id == profile_id))
