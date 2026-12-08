"""Operator workbench figures (prototype a5f7lKByn): own scope only, capability-filtered."""

import secrets
from datetime import timedelta
from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.config import ChargingIntegration, settings
from app.db import SessionLocal
from app.main import app
from app.models import (
    ChargingOrder,
    Connector,
    Equipment,
    RoleProfile,
    Station,
    SyncTask,
    User,
    now,
)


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


def test_customer_inventory_separates_sync_from_approval_and_respects_scope(accounts, monkeypatch):
    names, password, (own_id, other_id) = accounts
    tag = secrets.token_hex(6)
    with SessionLocal.begin() as db:
        own = db.get(Station, own_id)
        config = ChargingIntegration(
            channel="overview",
            base_url="https://charging.example.test",
            client_operator_id="CLIENT001",
            upstream_operator_id="UPSTRM001",
            local_operator_id=own.operator_id,
            area_codes={"350102": "测试"},
            operator_secret="test",
            sig_secret="test",
            data_secret="0123456789ABCDEF",
            data_iv="FEDCBA9876543210",
        )
        own.source = db.get(Station, other_id).source = config.source
        device = Equipment(station_id=own_id, external_id=tag, name="同步电桩", power_kw=120)
        task = SyncTask(
            source=config.source,
            operator_id=own.operator_id,
            request_key=tag,
            status="succeeded",
            completed_at=now(),
        )
        db.add_all([device, task])
        db.flush()
        db.add_all([Connector(equipment_id=device.id, external_id=f"{tag}-{i}") for i in range(2)])
        device_id, task_id = device.id, task.id
    monkeypatch.setattr(settings, "charging_integration", config)

    try:
        with (
            TestClient(app, client=("inventory-owner-" + tag, 1)) as owner,
            TestClient(app, client=("inventory-other-" + tag, 1)) as other,
        ):
            for client, name in zip((owner, other), names):
                assert client.post(
                    "/api/v1/auth/login", json={"username": name, "password": password}
                ).status_code == 200
            endpoint = "/api/v1/dashboard/operator-overview"
            body = owner.get(endpoint).json()
            assert body["stations"]["accessed"] == body["piles"]["total"] == 0
            inventory = body["customer_inventory"]
            assert inventory["last_success_at"]
            assert (inventory["stations"], inventory["pending_stations"]) == (1, 1)
            assert (inventory["equipment"], inventory["connectors"]) == (1, 2)
            assert inventory["recent_stations"] == [
                {"id": own_id, "name": "隔离测试", "district": "测试", "status": "pending"}
            ]
            assert other.get(endpoint).json()["customer_inventory"] is None
            with SessionLocal.begin() as db:
                db.scalar(select(User).where(User.username == names[0])).allowed_districts = ["其他"]
            scoped = owner.get(endpoint).json()["customer_inventory"]
            assert (scoped["stations"], scoped["pending_stations"]) == (0, 0)
            assert (scoped["equipment"], scoped["connectors"], scoped["recent_stations"]) == (0, 0, [])
    finally:
        with SessionLocal.begin() as db:
            db.execute(delete(Connector).where(Connector.equipment_id == device_id))
            db.execute(delete(Equipment).where(Equipment.id == device_id))
            db.execute(delete(SyncTask).where(SyncTask.id == task_id))
