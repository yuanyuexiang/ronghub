"""Reconcile a complete Beijing business day in the order backfill transaction."""

from datetime import date, datetime, time, timedelta
from decimal import Decimal

from pydantic import BaseModel, Field
from sqlalchemy import and_, or_, select

from app.charging_push_data import (
    Order,
    apply_order,
    order_energy_id,
    order_energy_source,
    scoped_stations,
    source_time,
)
from app.customer_charging import BEIJING, ChargingSyncError
from app.decimal_contracts import DecimalText
from app.models import ChargingOrder, EnergyRecord, Station
from app.operational_contracts import Count

DETAIL_LIMIT = 100


class OrderDifference(BaseModel):
    order_hint: str = Field(max_length=6)
    reason: str
    upstream_kwh: DecimalText | None
    local_kwh: DecimalText | None


class OrderReconciliation(BaseModel):
    upstream_orders: Count
    local_orders: Count
    matched_orders: Count
    duplicate_orders: Count
    recovered_orders: Count
    difference_count: Count
    upstream_kwh: DecimalText | None
    local_kwh: DecimalText | None
    differences: list[OrderDifference] = Field(max_length=DETAIL_LIMIT)
    truncated: bool


def _kwh(value: Decimal | None) -> str | None:
    return None if value is None else format(value, ".6f")


def _total(values) -> str | None:
    total = Decimal(0)
    for value in values:
        if value is None:
            return None
        total += value
    return _kwh(total)


def _rows(db, channel, model, day_filter, ids):
    # Include existing references on other days to prevent moving a completed order
    # across the midnight boundary. A collision outside the grant must fail closed.
    stmt = (
        select(model, Station.id)
        .outerjoin(Station, and_(Station.id == model.station_id, *scoped_stations(channel)))
        .where(or_(and_(Station.id.is_not(None), day_filter), model.external_id.in_(ids)))
    )
    if model is ChargingOrder:
        stmt = stmt.where(model.operator_id == channel.operator_id, model.source == channel.source)
    else:
        stmt = stmt.where(model.source == order_energy_source(channel.source))
    result = {}
    for row, station_id in db.execute(stmt):
        if station_id is None:
            raise ChargingSyncError("binding")
        result[row.external_id] = row
    return result


def _conflict(local, energy, target, row: Order, day: date):
    station, equipment, connector = target
    if local:
        if local.status != "completed":
            return "本地订单未正常完结"
        if local.ended_at.astimezone(BEIJING).date() != day:
            return "完结业务日不一致"
        if (
            local.station_id != station.id
            or local.equipment_external_id != equipment.external_id
            or local.connector_external_id != connector.external_id
        ):
            return "场站、设备或充电接口不一致"
        if local.kwh != row.Elect:
            return "订单电量不一致"
        started, ended = source_time(row.StartTime), source_time(row.EndTime)
        if local.started_at != started or local.ended_at != ended:
            return "订单起止时间不一致"
        if local.amount != row.Money or local.currency != (
            "CNY" if row.Money is not None else None
        ):
            return "订单金额不一致"
        if not energy and (
            local.source_updated_at != local.ended_at
            or local.duration_seconds != int((ended - started).total_seconds())
            or local.is_demo != (local.source == "demo")
        ):
            return "本地订单版本或时长不一致，缺少对应电量记录"
    if energy and (energy.day != day or energy.station_id != station.id or energy.kwh != row.Elect):
        return "订单对应的电量台账不一致"
    return None


def reconcile_orders(db, channel, targets, records: list[Order], day: date):
    """Caller holds operator and station locks and has resolved all authorized targets."""
    incoming = {}
    conflicts, uncertain_kwh = set(), set()
    for row in records:
        if row.OperatorID != channel.upstream_operator_id or row.ConnectorID not in targets:
            raise ChargingSyncError("binding")
        if source_time(row.EndTime).date() != day:
            raise ChargingSyncError("payload")
        prior = incoming.setdefault(row.StartChargeSeq, row)
        if prior != row:
            conflicts.add(row.StartChargeSeq)
            if prior.Elect != row.Elect:
                uncertain_kwh.add(row.StartChargeSeq)

    start = datetime.combine(day, time.min, BEIJING)
    end = start + timedelta(days=1)
    orders = _rows(
        db,
        channel,
        ChargingOrder,
        and_(
            ChargingOrder.status == "completed",
            ChargingOrder.ended_at >= start,
            ChargingOrder.ended_at < end,
        ),
        list(incoming),
    )
    daily = {
        key: order.kwh
        for key, order in orders.items()
        if order.status == "completed" and start <= order.ended_at < end
    }
    energy_ids = {key: order_energy_id(channel.operator_id, key) for key in incoming}
    energies = _rows(db, channel, EnergyRecord, EnergyRecord.day == day, list(energy_ids.values()))

    differences = []
    count = matched = recovered = changed = 0

    def difference(key, reason, upstream, local):
        nonlocal count
        count += 1
        if len(differences) < DETAIL_LIMIT:
            differences.append(
                OrderDifference(
                    order_hint="**" + key[-4:] if len(key) > 4 else "****",
                    reason=reason,
                    upstream_kwh=_kwh(upstream),
                    local_kwh=_kwh(local),
                )
            )

    for key in sorted(incoming):
        row = incoming[key]
        target = targets[row.ConnectorID]
        local = orders.get(key)
        energy = energies.pop(energy_ids[key], None)
        reason = (
            "上游同一订单号存在冲突"
            if key in conflicts
            else _conflict(local, energy, target, row, day)
        )
        if reason:
            difference(key, reason, None if key in uncertain_kwh else row.Elect, daily.get(key))
            continue
        # Backfill missing orders or their missing energy entry through the same
        # idempotent ingestion path as a callback. No write on inconsistent data.
        if not local or not energy:
            changed += apply_order(db, channel, target, row)
            if not local:
                recovered += 1
                daily[key] = row.Elect
        matched += 1

    for key in sorted(daily.keys() - incoming.keys()):
        energies.pop(order_energy_id(channel.operator_id, key), None)
        difference(key, "上游未返回本地完结订单", None, daily[key])
    for key in sorted(energies):
        difference(key, "订单电量记录缺少对应完结订单", None, energies[key].kwh)

    report = OrderReconciliation(
        upstream_orders=len(incoming),
        local_orders=len(daily),
        matched_orders=matched,
        duplicate_orders=len(records) - len(incoming),
        recovered_orders=recovered,
        difference_count=count,
        upstream_kwh=None if uncertain_kwh else _total(row.Elect for row in incoming.values()),
        local_kwh=_total(daily.values()),
        differences=differences,
        truncated=count > len(differences),
    )
    return {"orders": len(records), "changed": changed}, report.model_dump(mode="json")
