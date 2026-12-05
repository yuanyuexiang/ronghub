"""Prototype statistics pages: 建站统计, 利用率统计 and 充电时段统计.

Station counts are rebuilt from dated evidence: a station joins the stock on its first approved
access decision (else its source first-connection time) and leaves on an approved
decommissioning. Rated power is the station's current rated power. Utilization is completed
charging time over connector time in the period; every figure is limited to the caller's scope.
"""

import calendar
from datetime import date, datetime, time, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy import func, select

from app.decimal_contracts import DecimalText
from app.models import ApprovalAction, ChargingOrder, Operator, Station, StationApplication
from app.statistics import station_query

BEIJING = ZoneInfo("Asia/Shanghai")
ACCESSED = {"access_approved", "accepted", "operating", "decommissioned"}


class ConstructionRow(BaseModel):
    key: str
    name: str
    rank: int
    stations: int
    stations_mom_pct: DecimalText | None
    stations_yoy_pct: DecimalText | None
    power_kw: DecimalText
    power_mom_pct: DecimalText | None
    power_yoy_pct: DecimalText | None


class ConstructionReport(BaseModel):
    dimension: Literal["district", "operator"]
    granularity: Literal["month", "year"]
    period_end: date
    previous_end: date
    year_ago_end: date
    rows: list[ConstructionRow]


class UtilizationRow(BaseModel):
    period: str
    district_pct: DecimalText | None
    operator_pct: DecimalText | None
    station_pct: DecimalText | None


class UtilizationReport(BaseModel):
    granularity: Literal["week", "month", "year"]
    start_date: date
    end_date: date
    rows: list[UtilizationRow]


class HourRow(BaseModel):
    hour: int
    kwh: DecimalText
    orders: int


class HourlyReport(BaseModel):
    start_date: date
    end_date: date
    rows: list[HourRow]


def midnight(day):
    return datetime.combine(day, time.min, tzinfo=BEIJING)


def month_end(day):
    return date(day.year, day.month, calendar.monthrange(day.year, day.month)[1])


def change(now_value, before):
    if not before:
        return None
    pct = (Decimal(now_value) - Decimal(before)) * 100 / Decimal(before)
    return format(pct.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), "f")


def first_decisions(db, ids, kind):
    """Earliest approval of `kind` per station, as Beijing dates."""
    if not ids:
        return {}
    rows = db.execute(
        select(StationApplication.station_id, func.min(ApprovalAction.created_at))
        .join(ApprovalAction, ApprovalAction.application_id == StationApplication.id)
        .where(
            StationApplication.station_id.in_(ids),
            StationApplication.kind == kind,
            ApprovalAction.action == "approve",
        )
        .group_by(StationApplication.station_id)
    )
    return {sid: at.astimezone(BEIJING).date() for sid, at in rows}


def construction(db, user, dimension, granularity, point, district="", operator_id=None):
    today = datetime.now(BEIJING).date()
    if point > today:
        raise HTTPException(422, "统计日期不能晚于今天")
    if granularity == "month":
        end = min(month_end(point), today)
        previous = month_end(date(point.year, point.month, 1) - timedelta(days=1))
        year_ago = month_end(date(point.year - 1, point.month, 1))
    else:
        end = min(date(point.year, 12, 31), today)
        previous = year_ago = date(point.year - 1, 12, 31)
    stations = db.execute(
        station_query(user, district, operator_id)
        .with_only_columns(
            Station.id,
            Station.district,
            Station.operator_id,
            Station.status,
            Station.power_kw,
            Station.source_first_connected_at,
        )
        .order_by(Station.id)
    ).all()
    ids = [row.id for row in stations]
    joined = first_decisions(db, ids, "access")
    left = first_decisions(db, ids, "decommission")
    names = dict(
        db.execute(
            select(Operator.id, Operator.name).where(
                Operator.id.in_({row.operator_id for row in stations})
            )
        ).all()
    )
    groups = {}
    for row in stations:
        since = joined.get(row.id) or (
            row.source_first_connected_at.astimezone(BEIJING).date()
            if row.source_first_connected_at
            else None
        )
        if since is None and row.status not in ACCESSED:
            continue
        key = row.district if dimension == "district" else str(row.operator_id)
        name = row.district if dimension == "district" else names.get(row.operator_id, "")
        bucket = groups.setdefault(key, {"name": name or "未提供", "stock": []})
        bucket["stock"].append((since, left.get(row.id), Decimal(row.power_kw or 0)))

    def standing(stock, at):
        alive = [
            p
            for since, gone, p in stock
            if (since is None or since <= at) and (gone is None or gone > at)
        ]
        return len(alive), sum(alive, Decimal(0))

    rows = []
    for key, bucket in groups.items():
        count, power = standing(bucket["stock"], end)
        prior_count, prior_power = standing(bucket["stock"], previous)
        ago_count, ago_power = standing(bucket["stock"], year_ago)
        rows.append(
            {
                "key": key,
                "name": bucket["name"],
                "stations": count,
                "stations_mom_pct": change(count, prior_count),
                "stations_yoy_pct": change(count, ago_count),
                "power_kw": format(power.quantize(Decimal("0.01")), "f"),
                "power_mom_pct": change(power, prior_power),
                "power_yoy_pct": change(power, ago_power),
            }
        )
    rows.sort(key=lambda r: (-r["stations"], -Decimal(r["power_kw"]), r["name"]))
    for index, row in enumerate(rows, start=1):
        row["rank"] = index
    return ConstructionReport(
        dimension=dimension,
        granularity=granularity,
        period_end=end,
        previous_end=previous,
        year_ago_end=year_ago,
        rows=[ConstructionRow.model_validate(row) for row in rows],
    )


def periods(start, end, granularity):
    """Calendar buckets intersected with [start, end]: (label, first day, last day)."""
    out = []
    day = start
    while day <= end:
        if granularity == "week":
            last = day + timedelta(days=6 - day.weekday())
            label = f"{day.isoformat()} 至 {min(last, end).isoformat()}"
        elif granularity == "month":
            last = month_end(day)
            label = f"{day.year}-{day.month:02d}"
        else:
            last = date(day.year, 12, 31)
            label = str(day.year)
        last = min(last, end)
        out.append((label, day, last))
        day = last + timedelta(days=1)
    return out


def utilization(db, user, granularity, start, end, district="", operator_id=None, station_id=None):
    if start > end or (end - start).days > 366:
        raise HTTPException(422, "日期范围需有序且不超过一年")
    scoped = station_query(user)
    sets = {
        "district_pct": scoped.where(Station.district == district) if district else scoped,
        "operator_pct": scoped.where(Station.operator_id == operator_id) if operator_id else None,
        "station_pct": scoped.where(Station.id == station_id) if station_id else None,
    }
    rows = []
    for label, first, last in periods(start, end, granularity):
        begin, finish = midnight(first), midnight(last + timedelta(days=1))
        seconds = Decimal((finish - begin).total_seconds())
        row = {"period": label}
        for key, stmt in sets.items():
            if stmt is None:
                row[key] = None
                continue
            ids = stmt.with_only_columns(Station.id)
            connectors = db.scalar(
                stmt.with_only_columns(func.coalesce(func.sum(Station.connectors), 0))
            )
            busy = db.scalar(
                select(func.coalesce(func.sum(ChargingOrder.duration_seconds), 0)).where(
                    ChargingOrder.station_id.in_(ids),
                    ChargingOrder.status == "completed",
                    ChargingOrder.started_at >= begin,
                    ChargingOrder.started_at < finish,
                )
            )
            row[key] = (
                format(
                    (Decimal(busy) * 100 / (connectors * seconds)).quantize(
                        Decimal("0.01"), rounding=ROUND_HALF_UP
                    ),
                    "f",
                )
                if connectors
                else None
            )
        rows.append(UtilizationRow.model_validate(row))
    return UtilizationReport(granularity=granularity, start_date=start, end_date=end, rows=rows)


def hourly(db, user, start, end, district="", operator_id=None, station_id=None):
    if start > end or (end - start).days > 366:
        raise HTTPException(422, "日期范围需有序且不超过一年")
    stmt = station_query(user, district, operator_id)
    if station_id:
        stmt = stmt.where(Station.id == station_id)
    local = func.timezone("Asia/Shanghai", ChargingOrder.started_at)
    hour = func.extract("hour", local)
    found = {
        int(h): (kwh, count)
        for h, kwh, count in db.execute(
            select(hour, func.coalesce(func.sum(ChargingOrder.kwh), 0), func.count())
            .where(
                ChargingOrder.station_id.in_(stmt.with_only_columns(Station.id)),
                ChargingOrder.status == "completed",
                ChargingOrder.started_at >= midnight(start),
                ChargingOrder.started_at < midnight(end + timedelta(days=1)),
            )
            .group_by(hour)
        )
    }
    return HourlyReport(
        start_date=start,
        end_date=end,
        rows=[
            HourRow(
                hour=h,
                kwh=format(Decimal(found.get(h, (0, 0))[0]).quantize(Decimal("0.01")), "f"),
                orders=found.get(h, (0, 0))[1],
            )
            for h in range(24)
        ],
    )
