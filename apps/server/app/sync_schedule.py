"""Durable opt-in polling, serialized with manual pulls and configuration changes."""

import logging
import secrets
from datetime import date, datetime, time, timedelta
from types import SimpleNamespace

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator
from sqlalchemy import func, or_, select
from sqlalchemy.exc import SQLAlchemyError

from app.charging_interfaces import own_inventory_binding, sync_config
from app.config import settings
from app.connector_freshness import stale_expression
from app.customer_charging import BEIJING, ChargingSyncError
from app.db import SessionLocal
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


class ScheduleOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    inventory_minutes: int = Field(strict=True, ge=0, le=1440)
    status_minutes: int = Field(strict=True, ge=0, le=1440)
    orders_daily: StrictBool

    @field_validator("inventory_minutes")
    @classmethod
    def inventory_frequency(cls, value):
        if 0 < value < 5:
            raise ValueError("台账间隔至少为 5 分钟，0 表示关闭")
        return value


class ScheduleInput(ScheduleOptions):
    operator_id: int = Field(strict=True, gt=0)
    source: str = Field(min_length=1, max_length=50)


class SyncQuality(BaseModel):
    schedule: ScheduleOptions
    orders_available: bool
    stations: int
    connectors: int
    missing: int
    stale: int
    stale_minutes: int
    charging_stale_minutes: int
    last_inventory_at: datetime | None
    last_status_at: datetime | None
    last_order_day: date | None
    failed_24h: int
    pending: int


def order_scope(db, config, *, lock=False):
    """Do not expand the push grant to every district configured for pulling."""
    channel = db.get(ChargingPushChannel, config.local_operator_id, with_for_update=lock)
    if (
        not channel
        or channel.status != "active"
        or channel.source != config.source
        or channel.upstream_operator_id != config.upstream_operator_id
        or "notification_orderInfo" not in channel.methods
    ):
        return None
    districts = set(channel.districts).intersection(config.area_codes.values())
    if not districts:
        return None
    return SimpleNamespace(
        operator_id=channel.operator_id,
        source=channel.source,
        districts=sorted(districts),
        upstream_operator_id=channel.upstream_operator_id,
    )


def source_config(db, operator_id, source):
    binding = own_inventory_binding(db, operator_id)
    if not binding or binding[0] != source or source == "demo":
        return None
    return sync_config(db, operator_id, source, "inventory", binding[1])


def quality(db, config):
    at = now()
    oid, source = config.local_operator_id, config.source
    schedule = db.get(SyncSchedule, oid)
    if not schedule or schedule.source != source:
        options = ScheduleOptions(inventory_minutes=0, status_minutes=0, orders_daily=False)
    else:
        options = ScheduleOptions(
            inventory_minutes=schedule.inventory_minutes,
            status_minutes=schedule.status_minutes,
            orders_daily=schedule.order_day is not None,
        )
    stations, connectors, missing, stale = db.execute(
        select(
            func.count(func.distinct(Station.id)),
            func.count(Connector.id),
            func.count(Connector.id).filter(Connector.source_observed_at.is_(None)),
            func.count(Connector.id).filter(stale_expression(at)),
        )
        .select_from(Station)
        .outerjoin(Equipment, Equipment.station_id == Station.id)
        .outerjoin(Connector, Connector.equipment_id == Equipment.id)
        .where(
            Station.operator_id == oid,
            Station.source == source,
            Station.source_sync_state != "removed",
            Station.district.in_(set(config.area_codes.values())),
        )
    ).one()
    succeeded = SyncTask.status == "succeeded"
    inventory, status, day, failed, pending = db.execute(
        select(
            func.max(SyncTask.completed_at).filter(succeeded, SyncTask.purpose == "inventory"),
            func.max(SyncTask.completed_at).filter(succeeded, SyncTask.purpose == "status"),
            func.max(SyncTask.query_day).filter(succeeded, SyncTask.purpose == "orders"),
            func.count().filter(
                SyncTask.status == "failed", SyncTask.created_at >= at - timedelta(days=1)
            ),
            func.count().filter(SyncTask.status.in_(("pending", "retry", "running"))),
        ).where(
            SyncTask.source == source,
            SyncTask.operator_id == oid,
            SyncTask.purpose.in_(("inventory", "status", "orders")),
        )
    ).one()
    return SyncQuality(
        schedule=options,
        orders_available=order_scope(db, config) is not None,
        stations=stations,
        connectors=connectors,
        missing=missing,
        stale=stale,
        stale_minutes=settings.connector_stale_minutes,
        charging_stale_minutes=settings.charging_stale_minutes,
        last_inventory_at=inventory,
        last_status_at=status,
        last_order_day=day,
        failed_24h=failed,
        pending=pending,
    )


def set_schedule(db, body: ScheduleInput, at: datetime):
    # The caller locks Operator first. Re-saving unchanged options never resets progress.
    row = db.get(SyncSchedule, body.operator_id, with_for_update=True)
    if not row:
        row = SyncSchedule(operator_id=body.operator_id)
        db.add(row)
    if row.source != body.source:
        row.source = body.source
        row.status_due = row.inventory_due = row.order_day = None
    for purpose in ("inventory", "status"):
        field, due = f"{purpose}_minutes", f"{purpose}_due"
        minutes = getattr(body, field)
        if not minutes:
            setattr(row, due, None)
        elif getattr(row, field) != minutes or not getattr(row, due):
            setattr(row, due, at)
        setattr(row, field, minutes)
    if not body.orders_daily:
        row.order_day = None
    elif row.order_day is None:
        row.order_day = at.astimezone(BEIJING).date() - timedelta(days=1)
    db.flush()


def schedule_enabled(db, task):
    if task.pull_trigger != "scheduled":
        return True
    row = db.get(SyncSchedule, task.operator_id)
    if not row or row.source != task.source:
        return False
    if task.purpose == "orders":
        return row.order_day is not None
    return getattr(row, f"{task.purpose}_due", None) is not None


def _schedule_one(db, oid, at):
    from app.sync import enqueue_once

    if not db.scalar(
        select(Operator.id)
        .where(Operator.id == oid, Operator.enabled)
        .with_for_update(skip_locked=True)
    ):
        return
    row = db.get(SyncSchedule, oid, with_for_update=True)
    binding = own_inventory_binding(db, oid)
    if not row or not binding or binding[0] != row.source:
        return
    due = []
    for purpose in ("inventory", "status"):
        when = getattr(row, f"{purpose}_due")
        if when and when <= at:
            due.append((when, purpose))
    if row.order_day:
        when = datetime.combine(row.order_day + timedelta(days=1), time(1), BEIJING)
        if when <= at:
            config = sync_config(db, oid, row.source, "orders", binding[1])
            if config and order_scope(db, config):
                due.append((when, "orders"))
    if not due:
        return
    # Take one due job per source. The next sweep will pick up anything still due.
    _, purpose = min(due)
    _, created = enqueue_once(
        db,
        oid,
        "scheduled-" + secrets.token_hex(16),
        source=row.source,
        purpose=purpose,
        pull_trigger="scheduled",
        config_version=binding[1],
        query_day=row.order_day if purpose == "orders" else None,
    )
    if not created:
        return
    if purpose == "orders":
        row.order_day += timedelta(days=1)
    else:
        interval = timedelta(minutes=getattr(row, f"{purpose}_minutes"))
        setattr(row, f"{purpose}_due", at + interval)


def enqueue_due(at=None):
    at = at or now()
    local = at.astimezone(BEIJING)
    last_day = local.date() - timedelta(days=1 if local.hour >= 1 else 2)
    with SessionLocal() as db:
        ids = db.scalars(
            select(SyncSchedule.operator_id).where(
                or_(
                    SyncSchedule.inventory_due <= at,
                    SyncSchedule.status_due <= at,
                    SyncSchedule.order_day <= last_day,
                )
            )
        ).all()
    for oid in ids:
        try:
            with SessionLocal.begin() as db:
                _schedule_one(db, oid, at)
        except ChargingSyncError as exc:
            if exc.code != "active":
                logging.getLogger(__name__).warning("Source unavailable for operator %s", oid)
        except SQLAlchemyError:
            logging.getLogger(__name__).warning("Could not schedule pull for operator %s", oid)
