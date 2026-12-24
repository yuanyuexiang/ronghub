"""Durable worker for mock data and the configured customer station inventory."""

import argparse
import logging
import secrets
import threading
import time
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Protocol

import httpx
from sqlalchemy import and_, func, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError

from app import device_metadata, station_metadata
from app.alert_period_demo import records as demo_period_records
from app.alert_period_worker import process_one
from app.charging_interfaces import configured_source, sync_config
from app.charging_pull_logs import PullTrace, purge_expired_pulls
from app.charging_push import process_one as process_push
from app.charging_push_data import Order, PushDataError, connector_targets, source_time
from app.charging_push_logs import purge_expired
from app.config import settings
from app.customer_charging import (
    BEIJING,
    ChargingClient,
    ChargingSyncError,
    StationPull,
    pull_stations,
)
from app.db import SessionLocal
from app.models import Connector, Equipment, Operator, Station, SyncTask, now
from app.order_reconciliation import reconcile_orders
from app.pull_verification import complete_verification, resume_pending
from app.station_status_pull import fetch_customer_status, import_customer_status
from app.sync_schedule import enqueue_due, order_scope, schedule_enabled


class Adapter(Protocol):
    def fetch(self, operator_id: int) -> list[dict]: ...


class DemoAdapter:
    def fetch(self, operator_id: int) -> list[dict]:
        if not settings.demo_mode:
            raise ValueError("Demo adapter disabled")
        return [
            {
                "external_id": f"demo-{operator_id}",
                "name": "演示·接口同步场站",
                "district": "鼓楼区",
                "address": "模拟接口数据，非真实地址",
                "power_kw": "120.00",
                "station_type": "charging",
                "usage_type": "public",
                "construction_site": "building_parking",
                "site_state": "normal",
                "source_sync_state": "active",
                "source_first_connected_at": "2026-11-01T08:00:00+08:00",
                "source_first_reported_at": "2026-11-01T08:05:00+08:00",
                "supply_type": "direct",
                "electricity_tariff": "commercial",
                "supply_capacity": "160.125",
                "supply_capacity_unit": "kVA",
                "independent_connection": False,
                "parking_spaces": 0,
                "commissioned_on": "2026-10-01",
                "parking_fee_type": "onsite",
                "parking_fee_description": "演示数据，请以场地实际公示为准",
                "business_hours": "00:00–24:00（演示）",
                "filing_code": "DEMO-NOT-OFFICIAL",
                "station_contact_name": "演示联系人",
                "station_contact_phone": "DEMO-NOT-A-REAL-NUMBER",
                "longitude": "119.300000",
                "latitude": "26.080000",
                "coordinate_system": "wgs84",
                "location_is_demo": True,
                "alert_period_facts": demo_period_records(operator_id),
                "runtime_intervals": [
                    {
                        "external_id": f"demo-runtime-{operator_id}-{index}",
                        "equipment_external_id": "equipment-1",
                        "connector_external_id": connector,
                        "dimension": dimension,
                        "state": state,
                        "started_at": f"2026-11-01T{start}+08:00",
                        "ended_at": f"2026-11-01T{end}+08:00",
                        "source_updated_at": "2026-11-01T12:05:00+08:00",
                    }
                    for index, (connector, dimension, state, start, end) in enumerate(
                        [
                            ("connector-1", "connectivity", "online", "08:00:00", "10:00:00"),
                            ("connector-1", "connectivity", "offline", "10:00:00", "11:00:00"),
                            ("connector-1", "connectivity", "unknown", "11:00:00", "11:30:00"),
                            ("connector-1", "operation", "charging", "08:00:00", "09:00:00"),
                            ("connector-1", "operation", "faulted", "09:00:00", "09:30:00"),
                            ("connector-1", "operation", "maintenance", "09:30:00", "10:00:00"),
                            ("connector-1", "operation", "unknown", "10:00:00", "10:30:00"),
                            ("connector-1", "operation", "available", "10:30:00", "11:00:00"),
                            ("", "connectivity", "online", "08:00:00", "12:00:00"),
                        ]
                    )
                ],
                "faults": [
                    {
                        "external_id": f"demo-fault-{operator_id}-1",
                        "equipment_external_id": "equipment-1",
                        "connector_external_id": "connector-1",
                        "fault_code": "DEMO-THERMAL",
                        "status": "recovered",
                        "severity": "warning",
                        "started_at": "2026-11-01T07:00:00+08:00",
                        "recovered_at": "2026-11-01T07:30:00+08:00",
                        "source_updated_at": "2026-11-01T11:10:00+08:00",
                    },
                    {
                        "external_id": f"demo-fault-{operator_id}-2",
                        "equipment_external_id": "equipment-1",
                        "connector_external_id": "connector-2",
                        "fault_code": "DEMO-COMMS",
                        "status": "active",
                        "severity": "critical",
                        "started_at": "2026-11-01T10:00:00+08:00",
                        "source_updated_at": "2026-11-01T11:10:00+08:00",
                    },
                ],
                "hourly_energy": [
                    {
                        "meter_scope": "station",
                        "started_at": "2026-11-01T08:00:00+08:00",
                        "ended_at": "2026-11-01T09:00:00+08:00",
                        "kwh": "8.125000",
                        "source_updated_at": "2026-11-01T11:05:00+08:00",
                    },
                    {
                        "meter_scope": "station",
                        "started_at": "2026-11-01T09:00:00+08:00",
                        "ended_at": "2026-11-01T10:00:00+08:00",
                        "kwh": None,
                        "source_updated_at": "2026-11-01T11:05:00+08:00",
                    },
                    {
                        "meter_scope": "station",
                        "started_at": "2026-11-01T10:00:00+08:00",
                        "ended_at": "2026-11-01T11:00:00+08:00",
                        "kwh": "0.000000",
                        "source_updated_at": "2026-11-01T11:05:00+08:00",
                    },
                ],
                "subsidy_device_scopes": [
                    {
                        "external_id": f"demo-scope-{operator_id}-{day}",
                        "day": f"2026-11-0{day}",
                        "equipment_external_ids": ["equipment-1"],
                        "complete": True,
                        "source_updated_at": "2026-11-05T01:00:00+08:00",
                    }
                    for day in [1, 2, 3]
                ],
                "subsidy_device_days": [
                    {
                        "external_id": f"demo-device-day-{operator_id}-{index}",
                        "scope_external_id": f"demo-scope-{operator_id}-{index}",
                        "equipment_external_id": "equipment-1",
                        "day": f"2026-11-0{index}",
                        "equipment_name": "演示直流设备",
                        "equipment_type": "dc",
                        "power_kw": "120.00",
                        "production_date": "2025-01-01",
                        "business_kind": "charging",
                        "energy_kwh": kwh,
                        "energy_complete": complete,
                        "metric_basis": "calendar_day_seconds_v1",
                        "fault_observed_seconds": observed,
                        "fault_unknown_seconds": "0",
                        "fault_seconds": "0",
                        "offline_observed_seconds": observed,
                        "offline_unknown_seconds": "0",
                        "offline_seconds": "0",
                        "source_updated_at": "2026-11-05T01:00:00+08:00",
                    }
                    for index, kwh, complete, observed in [
                        (1, "42.125000", True, "86400"),
                        (2, "0.000000", True, "86400"),
                        (3, None, False, "43200"),
                    ]
                ],
                "orders": [
                    {
                        "external_id": f"demo-order-{operator_id}-1",
                        "equipment_external_id": "equipment-1",
                        "connector_external_id": "connector-1",
                        "status": "completed",
                        "started_at": "2026-11-01T08:00:00+08:00",
                        "ended_at": "2026-11-01T09:00:00+08:00",
                        "duration_seconds": 3300,
                        "kwh": "42.005000",
                        "amount": "50.41",
                        "currency": "CNY",
                        "source_updated_at": "2026-11-01T09:05:00+08:00",
                    }
                ],
                "equipment": [
                    {
                        "external_id": "equipment-1",
                        "name": "演示直流设备",
                        "equipment_type": "dc",
                        "model_name": "DEMO-MODEL-DC",
                        "manufactured_on": "2024-02-29",
                        "source_unique_code": "DEMO-REPORTED-ONLY",
                        "power_kw": "120.00",
                        "connectors": [
                            {
                                "external_id": "connector-1",
                                "status": "available",
                                "name": "演示1号终端",
                                "interface_type": "直流接口枪头（演示）",
                            },
                            {
                                "external_id": "connector-2",
                                "status": "charging",
                                "name": "演示2号终端",
                                "interface_type": "直流接口枪头（演示）",
                            },
                        ],
                    }
                ],
            }
        ]


def require_demo_operator(db, operator_id: int) -> None:
    if configured_source(db, operator_id):
        raise ChargingSyncError("demo_binding")


def lock_sync_source(db, source: str):
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:source, 0))"),
        {"source": source},
    )


def enqueue_once(
    db, operator_id: int, request_key: str, *, source: str = "demo",
    purpose: str = "inventory", config_version: int | None = None, query_day: date | None = None,
    pull_trigger: str | None = None, force_full: bool = False,
):
    if force_full and (source == "demo" or purpose != "inventory"):
        raise ValueError("Full pulls require a customer station inventory")
    same_request = select(SyncTask).where(
        SyncTask.source == source, SyncTask.request_key == request_key
    )
    if source == "demo":
        require_demo_operator(db, operator_id)
    else:
        lock_sync_source(db, source)
        if db.scalar(
            select(SyncTask.id)
            .where(
                SyncTask.source == source, SyncTask.operator_id != operator_id,
                SyncTask.purpose == "inventory",
            )
            .limit(1)
        ):
            raise ChargingSyncError("binding")
        task = db.scalar(same_request)
        if task:
            if task.force_full != force_full:
                raise ValueError("Idempotency key belongs to a different pull mode")
            return task, False
        if db.scalar(
            select(SyncTask.id)
            .where(SyncTask.source == source, SyncTask.status.in_(["pending", "running", "retry"]))
            .limit(1)
        ):
            raise ChargingSyncError("active")
    task_id = db.scalar(
        insert(SyncTask)
        .values(source=source, operator_id=operator_id, request_key=request_key,
                purpose=purpose, config_version=config_version, query_day=query_day,
                pull_trigger=pull_trigger, force_full=force_full,
                pull_mode="full" if force_full else None)
        .on_conflict_do_nothing(index_elements=["source", "request_key"])
        .returning(SyncTask.id)
    )
    if task_id:
        return db.get(SyncTask, task_id), True
    task = db.scalar(same_request)
    if task.operator_id != operator_id:
        raise ValueError("Idempotency key belongs to another operator")
    return task, False


def enqueue(db, operator_id: int, request_key: str):
    task, _created = enqueue_once(db, operator_id, request_key)
    return task


def claim(task_id: int | None = None):
    token = secrets.token_urlsafe(24)
    with SessionLocal.begin() as db:
        # Exhausted tasks abandoned by crashed workers must not remain running forever.
        for t in db.scalars(
            select(SyncTask)
            .where(
                SyncTask.status == "running",
                SyncTask.lease_until <= now(),
                SyncTask.attempts >= SyncTask.max_attempts,
            )
            .with_for_update(skip_locked=True)
        ):
            t.status, t.error, t.lease_owner, t.lease_until = (
                "failed",
                "任务租约到期且超过重试次数",
                None,
                None,
            )
        task = db.scalar(
            select(SyncTask)
            .where(
                SyncTask.attempts < SyncTask.max_attempts,
                *([SyncTask.id == task_id] if task_id is not None else []),
                or_(
                    and_(SyncTask.status.in_(["pending", "retry"]), SyncTask.available_at <= now()),
                    and_(SyncTask.status == "running", SyncTask.lease_until <= now()),
                ),
            )
            .order_by(SyncTask.id)
            .with_for_update(skip_locked=True)
            .limit(1)
        )
        if not task:
            return None
        task.status, task.lease_owner = "running", token
        task.lease_until = now() + timedelta(seconds=120)
        task.attempts += 1
        # Freeze the actual query before I/O so retries and the history share one scope.
        if task.source != "demo" and task.purpose in ("inventory", "verify") and not task.pull_mode:
            cursor = None
            if task.purpose == "inventory" and not task.force_full:
                cursor = db.scalar(
                    select(func.max(SyncTask.source_cursor)).where(
                        SyncTask.source == task.source,
                        SyncTask.operator_id == task.operator_id,
                        SyncTask.purpose == "inventory",
                        SyncTask.status == "succeeded",
                    )
                )
            task.pull_mode = "incremental" if cursor else "full"
            if cursor:
                task.query_since = (cursor - timedelta(minutes=5)).replace(microsecond=0)
        return task.id, token, task.operator_id, task.source


def renew(task_id: int, token: str):
    with SessionLocal.begin() as db:
        # A renewal must not hang the heartbeat or revive an expired/reassigned lease.
        db.execute(text("SET LOCAL lock_timeout = '2s'"))
        db.execute(text("SET LOCAL statement_timeout = '5s'"))
        current = now()
        result = db.execute(
            update(SyncTask)
            .where(
                SyncTask.id == task_id,
                SyncTask.status == "running",
                SyncTask.lease_owner == token,
                SyncTask.lease_until > current,
            )
            .values(lease_until=current + timedelta(seconds=120))
        )
        return result.rowcount == 1


@contextmanager
def lease_heartbeat(task_id: int, token: str, interval: float = 30):
    stopped, lost = threading.Event(), threading.Event()

    def keep_alive():
        while not stopped.wait(interval):
            try:
                if not renew(task_id, token):
                    lost.set()
                    return
            except Exception:  # noqa: BLE001 - fail closed; caller must not commit stale results
                lost.set()
                return

    worker = threading.Thread(target=keep_alive, daemon=True, name="sync-lease-heartbeat")
    worker.start()
    try:
        yield lost
    finally:
        stopped.set()
        worker.join(timeout=6)
        if worker.is_alive():
            lost.set()


def ingest(db, source, operator_id, records, *, inventory_only=False, changes=None):
    from app import (
        alert_period_facts,
        faults,
        hourly_energy,
        orders,
        runtime,
        subsidy_device_days,
        subsidy_device_scopes,
    )

    stations_created = stations_updated = 0
    equipment_count = connector_count = 0
    order_count = hourly_count = fault_count = runtime_count = device_day_count = 0
    for record in records:
        # Explicit ownership and uniqueness: a source key cannot be reassigned across enterprises.
        existing = db.scalar(
            select(Station).where(
                Station.source == source, Station.external_id == record["external_id"]
            )
        )
        if existing and existing.operator_id != operator_id:
            raise ValueError("Station ownership mismatch")
        values = {
            "source": source,
            "operator_id": operator_id,
            "external_id": record["external_id"],
            "name": record["name"],
            "district": record["district"],
            "address": record["address"],
            "power_kw": Decimal(record["power_kw"]),
            "connectors": sum(len(e["connectors"]) for e in record["equipment"]),
            "synced_at": now(),
            **station_metadata.values(record),
        }
        if inventory_only:
            # Compare stored station data, ignoring the timestamp of a replayed pull.
            fields = [getattr(Station, key) for key in values if key != "synced_at"]
            before = tuple(getattr(existing, field.key) for field in fields) if existing else None
        sid = db.scalar(
            insert(Station)
            .values(**values)
            .on_conflict_do_update(
                index_elements=["source", "external_id"],
                set_={
                    k: v
                    for k, v in values.items()
                    if k not in {"source", "external_id", "operator_id"}
                },
                where=Station.operator_id == operator_id,
            )
            .returning(Station.id)
        )
        if sid is None:
            raise ValueError("Station ownership mismatch")
        for equipment in record["equipment"]:
            if inventory_only and db.scalar(
                select(Equipment.id)
                .join(Station)
                .where(
                    Station.source == source,
                    Equipment.external_id == equipment["external_id"],
                    Equipment.station_id != sid,
                )
                .limit(1)
            ):
                raise ChargingSyncError("identity")
            equipment_values = {
                "name": equipment["name"],
                "power_kw": Decimal(equipment["power_kw"]),
                **device_metadata.equipment_values(equipment),
            }
            eid = db.scalar(
                insert(Equipment)
                .values(
                    station_id=sid,
                    external_id=equipment["external_id"],
                    **equipment_values,
                )
                .on_conflict_do_update(
                    index_elements=["station_id", "external_id"],
                    set_=equipment_values,
                )
                .returning(Equipment.id)
            )
            equipment_count += 1
            for connector in equipment["connectors"]:
                connector_values = device_metadata.connector_values(connector)
                if inventory_only and db.scalar(
                    select(Connector.id)
                    .join(Equipment)
                    .join(Station)
                    .where(
                        Station.source == source,
                        Connector.external_id == connector["external_id"],
                        Connector.equipment_id != eid,
                    )
                    .limit(1)
                ):
                    raise ChargingSyncError("identity")
                immutable = {"external_id", "status"} if inventory_only else {"external_id"}
                db.execute(
                    insert(Connector)
                    .values(equipment_id=eid, **connector_values)
                    .on_conflict_do_update(
                        index_elements=["equipment_id", "external_id"],
                        set_={k: v for k, v in connector_values.items() if k not in immutable},
                    )
                )
                connector_count += 1
        if inventory_only:
            # Entries omitted by the upstream feed stay on the ledger.
            power, count = db.execute(
                select(
                    select(func.coalesce(func.sum(Equipment.power_kw), 0))
                    .where(Equipment.station_id == sid)
                    .scalar_subquery(),
                    select(func.count(Connector.id))
                    .join(Equipment)
                    .where(Equipment.station_id == sid)
                    .scalar_subquery(),
                )
            ).one()
            if power > Decimal("9999999999.99"):
                raise ChargingSyncError("payload")
            # RETURNING includes retained devices and database-rounded coordinates.
            after = db.execute(
                update(Station)
                .where(Station.id == sid)
                .values(power_kw=power, connectors=count)
                .returning(*fields)
            ).one()
            if before is None:
                stations_created += 1
            elif before != tuple(after):
                stations_updated += 1
            if changes is not None:
                changes[record["external_id"]] = (
                    "新增" if before is None else "更新" if before != tuple(after) else "无变化"
                )
        if "subsidy_device_scopes" in record:
            subsidy_device_scopes.ingest(
                db,
                source,
                operator_id,
                db.get(Station, sid),
                record["subsidy_device_scopes"],
                is_demo=(source == "demo"),
            )
        if "subsidy_device_days" in record:
            result = subsidy_device_days.ingest(
                db,
                source,
                operator_id,
                db.get(Station, sid),
                record["subsidy_device_days"],
                is_demo=(source == "demo"),
            )
            device_day_count += result["received"]
        if "orders" in record:
            result = orders.ingest(
                db,
                source,
                operator_id,
                db.get(Station, sid),
                record["orders"],
                is_demo=(source == "demo"),
            )
            order_count += result["received"]
        if "runtime_intervals" in record:
            result = runtime.ingest(
                db,
                source,
                operator_id,
                db.get(Station, sid),
                record["runtime_intervals"],
                is_demo=(source == "demo"),
            )
            runtime_count += result["received"]
        if "faults" in record:
            result = faults.ingest(
                db,
                source,
                operator_id,
                db.get(Station, sid),
                record["faults"],
                is_demo=(source == "demo"),
            )
            fault_count += result["received"]
        if "alert_period_facts" in record:
            alert_period_facts.ingest(
                db,
                station_id=sid,
                operator_id=operator_id,
                source=source,
                records=record["alert_period_facts"],
            )
        if "hourly_energy" in record:
            result = hourly_energy.ingest(
                db,
                source,
                operator_id,
                db.get(Station, sid),
                record["hourly_energy"],
                is_demo=(source == "demo"),
            )
            hourly_count += result["received"]
    inventory = {
        "stations": len(records),
        "equipment": equipment_count,
        "connectors": connector_count,
    }
    if inventory_only:
        return {**inventory, "stations_created": stations_created, "stations_updated": stations_updated}
    return {
        **inventory,
        "orders": order_count,
        "hourly_energy": hourly_count,
        "faults": fault_count,
        "runtime_intervals": runtime_count,
        "subsidy_device_days": device_day_count,
    }


def fetch_customer_inventory(task: SyncTask, trace: PullTrace) -> tuple[StationPull, datetime]:
    with SessionLocal() as db:
        config = sync_config(db, task.operator_id, task.source, task.purpose, task.config_version)
        if config is None:
            raise ChargingSyncError("binding")
    anchor = now()
    with httpx.Client(timeout=15, follow_redirects=False, trust_env=False) as http:
        result = pull_stations(config, ChargingClient(config, http, trace), task.query_since)
    return result, anchor


def fetch_customer_orders(source, operator_id, config_version, day):
    with SessionLocal() as db:
        config = sync_config(db, operator_id, source, "orders", config_version)
        if config is None or day is None or order_scope(db, config) is None:
            raise ChargingSyncError("binding")
    with httpx.Client(timeout=15, follow_redirects=False, trust_env=False) as http:
        client = ChargingClient(config, http)
        records = []
        for hour in range(0, 24, 6):
            start = datetime(day.year, day.month, day.day, hour, tzinfo=BEIJING)
            end = start + timedelta(hours=6, seconds=-1)
            payload = client.query("query_order_info", {
                "QueryStartTime": start.strftime("%Y-%m-%d %H:%M:%S"),
                "QueryEndTime": end.strftime("%Y-%m-%d %H:%M:%S"),
            })
            if payload.get("SuccStat", 0) != 0:
                raise ChargingSyncError("payload")
            batch = payload.get("OrderInfos")
            if not isinstance(batch, list) or len(batch) >= 10000:
                raise ChargingSyncError("payload")
            try:
                mapped = [Order.model_validate(row) for row in batch]
                if any(
                    row.OperatorID != config.upstream_operator_id
                    or not start <= source_time(row.EndTime) <= end for row in mapped
                ):
                    raise ChargingSyncError("binding")
            except (TypeError, ValueError):
                raise ChargingSyncError("payload") from None
            records.extend(mapped)
    return records


def import_customer_orders(db, config, records, day):
    scope = order_scope(db, config, lock=True)
    if scope is None:
        raise ChargingSyncError("binding")
    try:
        targets = connector_targets(db, scope, {row.ConnectorID for row in records}, lock=True)
    except PushDataError:
        raise ChargingSyncError("binding") from None
    return reconcile_orders(db, scope, targets, records, day)


def execute(claimed, adapter: Adapter | None = None):
    task_id, token, operator_id, source = claimed
    trace = None
    try:
        pulled = None
        with lease_heartbeat(task_id, token) as lease_lost:
            with SessionLocal() as db:
                task = db.get(SyncTask, task_id)
                purpose, config_version, query_day = task.purpose, task.config_version, task.query_day
                if not schedule_enabled(db, task):
                    raise ChargingSyncError("disabled")
                if source == "demo":
                    require_demo_operator(db, operator_id)
            if source == "demo":
                records = (adapter or DemoAdapter()).fetch(operator_id)
            elif purpose == "status":
                records = fetch_customer_status(source, operator_id, config_version)
            elif purpose == "orders":
                records = fetch_customer_orders(source, operator_id, config_version, query_day)
            else:
                trace = PullTrace(task)
                pulled, anchor = fetch_customer_inventory(task, trace)
                trace.finish()
                records = pulled.records
        if lease_lost.is_set():
            return False
        with SessionLocal.begin() as db:
            task = db.scalar(select(SyncTask).where(SyncTask.id == task_id).with_for_update())
            if task.status != "running" or task.lease_owner != token or task.lease_until <= now():
                return False
            db.get(Operator, operator_id, with_for_update=True)
            if source == "demo":
                require_demo_operator(db, operator_id)
                result = ingest(db, source, operator_id, records)
            elif not (config := sync_config(db, operator_id, source, purpose, config_version)):
                raise ChargingSyncError("binding")
            elif not schedule_enabled(db, task):
                raise ChargingSyncError("disabled")
            elif purpose == "status":
                result = import_customer_status(db, config, records)
            elif purpose == "orders":
                result, task.reconciliation = import_customer_orders(db, config, records, query_day)
            elif purpose == "verify":
                if pulled.invalid:
                    raise ChargingSyncError("invalid_inventory")
                if not records:
                    raise ChargingSyncError("empty_inventory")
                result = {"stations": len(records), "excluded": pulled.excluded, "invalid": pulled.invalid}
            else:
                result = ingest(db, source, operator_id, records, inventory_only=True, changes=trace.changes)
                result.update(excluded=pulled.excluded, invalid=pulled.invalid)
                task.ledger_stations = db.scalar(
                    select(func.count(Station.id)).where(
                        Station.operator_id == operator_id, Station.source == source
                    )
                )
                if records and not pulled.invalid:
                    task.source_cursor = anchor
            task.result = result
            task.status, task.completed_at, task.error = "succeeded", now(), None
            task.lease_owner, task.lease_until = None, None
            if trace:
                trace.store(db, task)
            if purpose == "verify":
                complete_verification(db, task, config)
        return True
    except Exception as error:  # noqa: BLE001 - persist sanitized failures at the worker boundary
        # Do not persist upstream payloads or exception strings that may contain credentials.
        with SessionLocal.begin() as db:
            task = db.scalar(select(SyncTask).where(SyncTask.id == task_id).with_for_update())
            if task and task.lease_owner == token:
                upstream = error if isinstance(error, ChargingSyncError) else None
                can_retry = upstream is None or upstream.retryable
                task.status = (
                    "retry" if can_retry and task.attempts < task.max_attempts else "failed"
                )
                task.error = (
                    str(upstream)
                    if upstream
                    else "同步失败，请检查适配器及输入数据；可在任务记录查看尝试次数"
                )
                task.available_at = now() + timedelta(seconds=30 * task.attempts)
                task.lease_owner, task.lease_until = None, None
                if trace:
                    trace.finish(error)
                    trace.store(db, task)
                if task.purpose == "verify" and task.status == "failed":
                    db.get(Operator, operator_id, with_for_update=True)
                    complete_verification(db, task)
        return False
    finally:
        if trace:
            trace.close()


def push_worker():
    next_cleanup = 0
    while True:
        if time.monotonic() >= next_cleanup:
            try:
                more_pulls = purge_expired_pulls()
                next_cleanup = time.monotonic() + (1 if purge_expired() or more_pulls else 3600)
            except SQLAlchemyError:
                logging.getLogger(__name__).warning("Charging callback log cleanup failed")
                next_cleanup = time.monotonic() + 60
        try:
            if process_push():
                continue
        except SQLAlchemyError:
            logging.getLogger(__name__).warning("Charging callback worker could not reach the data store")
        time.sleep(2)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    if not args.once:
        threading.Thread(target=push_worker, name="charging-callbacks", daemon=True).start()
    next_check = 0
    while True:
        if time.monotonic() >= next_check:
            resume_pending()
            if not args.once:
                enqueue_due()
            next_check = time.monotonic() + 15
        task = claim()
        if task:
            execute(task)
        process_one()
        if args.once:
            process_push()
            purge_expired()
            purge_expired_pulls()
            break
        if not task:
            time.sleep(2)


if __name__ == "__main__":
    main()
