"""Current inventory and independent period observations for the Web workbench."""

from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import Date, DateTime, case, cast, func, select, tuple_

from app.authorization import permissions
from app.charging_report import OrderStream, Period, window
from app.connector_freshness import displayed_status
from app.decimal_contracts import DecimalText
from app.device_metadata import EquipmentType
from app.energy_rollup import ORDER_PREFIX
from app.models import (
    ApprovalAction,
    ChargingOrder,
    Connector,
    EnergyRecord,
    Equipment,
    Registration,
    Station,
    StationApplication,
)
from app.orders import statement
from app.scopes import station_scope

BEIJING = ZoneInfo("Asia/Shanghai")


class OperationsFilters(BaseModel):
    district: str = Field(default="", max_length=50)
    operator_id: int | None = Field(default=None, ge=1, le=2147483647)
    status: Literal["", "pending", "access_approved", "accepted", "operating", "decommissioned"] = (
        ""
    )
    # Prototype 4lQnzdwoZ offers 充电 / 换电; specific charging device types stay accepted.
    equipment_type: EquipmentType | Literal["", "swapping", "charging"] = ""
    min_power: Decimal | None = Field(default=None, ge=0, le=9999999999)
    max_power: Decimal | None = Field(default=None, ge=0, le=9999999999)

    @model_validator(mode="after")
    def check_range(self):
        if (
            self.min_power is not None
            and self.max_power is not None
            and self.min_power > self.max_power
        ):
            raise ValueError("最小功率不能大于最大功率")
        return self


class StockGroup(BaseModel):
    key: str
    count: int
    share_pct: DecimalText | None


class PeriodEnergy(BaseModel):
    source: str
    kwh: DecimalText
    records: int
    observed_station_days: int
    duplicate_station_days: int


class MonthObservation(BaseModel):
    month: date
    kwh: DecimalText | None
    records: int


class TrendStream(BaseModel):
    source: str
    months: list[MonthObservation]


class DayObservation(BaseModel):
    day: date
    kwh: DecimalText | None


class DailyTrendStream(BaseModel):
    source: str
    days: list[DayObservation]


class ApprovalCounts(BaseModel):
    approved: int
    rejected: int
    submitted: int
    other: int
    approval_rate_pct: None = None
    notice: str = (
        "当前接入申请状态计数，不是去重场站通过率；正式审核通过率的分母及退回重报口径待确认。"
    )


class ApprovalMonth(BaseModel):
    month: date
    approved: int
    rejected: int
    # Approved / (approved + rejected) access decisions taken that month; None without any.
    rate_pct: DecimalText | None


# Prototype 4lQnzdwoZ 充电设备 tiles; source states fold into its six labels.
CONNECTOR_GROUPS = {
    "offline": ("offline",),
    "available": ("available", "idle"),
    "fault": ("fault", "faulted"),
    "occupied": (
        "occupied",
        "preparing",
        "reserved",
        "finishing",
        "suspended_ev",
        "suspended_evse",
    ),
    "disabled": ("unavailable",),
    "charging": ("charging",),
}


class OperationsDashboard(BaseModel):
    period: Period
    period_date: date
    start_date: date
    end_date: date
    start_at: str
    end_at: str
    current_stations: int
    current_equipment: int
    current_equipment_power_kw: DecimalText
    charging_equipment_power_kw: DecimalText | None = None
    equipment_types: dict[str, int]
    operators_with_stations: int
    approved_company_records: int | None
    statuses: list[StockGroup]
    station_types: list[StockGroup]
    districts: list[StockGroup]
    approvals: ApprovalCounts | None
    orders: list[OrderStream] | None
    energy: list[PeriodEnergy] | None
    trend_start_date: date
    trend_end_date: date
    energy_trend: list[TrendStream] | None
    daily_energy_trend: list[DailyTrendStream] | None = None
    # Prototype 4lQnzdwoZ: 接入平台通过率, 场站接入状态 and 充电设备 tiles.
    approval_trend: list[ApprovalMonth] | None = None
    offline_stations: int = 0
    connectors: int = 0
    connector_states: dict[str, int] = Field(default_factory=dict)
    source_completeness_verified: Literal[False] = False
    notice: str = "场站分布为当前授权台账状态，不反推历史库存或累计接入历史。订单按北京开始时间归属且仅汇总已完成的已知指标；日电量按业务日分来源独立统计，不互相补造，缺观测不填零。最近12个月截至所选日期，首月从月初起，末月可能未结束。企业审核计数只含留存的通过记录，不把旧台账当审核证明。"


def datetime_start(day):
    """Beijing midnight of a calendar day, as an aware datetime."""
    return datetime.combine(day, time.min, tzinfo=BEIJING)


def last_day_after(day):
    return day + timedelta(days=1)


def report(db, user, period, point, include_daily_trend=False, filters=None):
    if user.role not in {"regulator", "operator"}:
        raise HTTPException(403, "协会工作台不开放运营业务观测")
    first, last, start, end = window(period, point)
    filters = filters or OperationsFilters()
    stations = station_scope(
        select(
            Station.id, Station.operator_id, Station.status, Station.station_type, Station.district
        ),
        user,
    )
    for key in ("district", "operator_id", "status"):
        value = getattr(filters, key)
        if value not in (None, ""):
            stations = stations.where(getattr(Station, key) == value)
    if filters.min_power is not None:
        stations = stations.where(Station.power_kw >= filters.min_power)
    if filters.max_power is not None:
        stations = stations.where(Station.power_kw <= filters.max_power)
    if filters.equipment_type == "swapping":
        stations = stations.where(Station.station_type.in_(["swapping", "mixed"]))
    elif filters.equipment_type == "charging":
        stations = stations.where(Station.station_type.in_(["charging", "mixed"]))
    elif filters.equipment_type:
        stations = stations.where(
            Station.id.in_(
                select(Equipment.station_id).where(
                    Equipment.equipment_type == filters.equipment_type
                )
            )
        )
    stock = stations.subquery()
    total = db.scalar(select(func.count()).select_from(stock))
    granted = permissions(db, user)

    def groups(column):
        values = db.execute(select(column, func.count()).group_by(column).order_by(column))
        return [
            StockGroup(
                key=key,
                count=count,
                share_pct=format((Decimal(count) * 100 / total).quantize(Decimal("0.01")), "f")
                if total
                else None,
            )
            for key, count in values
        ]

    approvals = None
    if "applications.read" in granted:
        counts = dict(
            db.execute(
                select(StationApplication.status, func.count())
                .where(
                    StationApplication.station_id.in_(select(stock.c.id)),
                    StationApplication.kind == "access",
                )
                .group_by(StationApplication.status)
            ).all()
        )
        approvals = ApprovalCounts(
            approved=counts.pop("approved", 0),
            rejected=counts.pop("rejected", 0),
            submitted=counts.pop("submitted", 0),
            other=sum(counts.values()),
        )
    streams = None
    if "orders.read" in granted:
        params = {
            "q": "",
            "station_id": None,
            "operator_id": None,
            "equipment_external_id": "",
            "status": "",
            "source": "",
            "start_at": start,
            "end_at": end,
        }
        orders = statement(user, params)
        if any(value not in (None, "") for value in filters.model_dump().values()):
            orders = orders.where(ChargingOrder.station_id.in_(select(stock.c.id)))
        base = orders.subquery()
        complete = base.c.status == "completed"
        values = [
            base.c.source,
            base.c.is_demo,
            func.count().label("observed_orders"),
            func.count().filter(complete).label("completed_orders"),
        ]
        for name in ["kwh", "duration_seconds", "amount"]:
            values.extend(
                [
                    func.sum(base.c[name]).filter(complete).label(name),
                    func.count(base.c[name]).filter(complete).label(name + "_known"),
                ]
            )
        streams = []
        for row in db.execute(
            select(*values)
            .group_by(base.c.source, base.c.is_demo)
            .order_by(base.c.source, base.c.is_demo)
        ):
            data = dict(row._mapping)
            for name in ["kwh", "duration_seconds", "amount"]:
                value = data[name]
                known = data.pop(name + "_known")
                data[name] = {
                    "value": str(value) if value is not None else None,
                    "known_orders": known,
                    "missing_orders": data["completed_orders"] - known,
                }
            streams.append(OrderStream.model_validate(data))
    month_index = point.year * 12 + point.month - 1 - 11
    trend_first = date(month_index // 12, month_index % 12 + 1, 1)
    months = [date((month_index + i) // 12, (month_index + i) % 12 + 1, 1) for i in range(12)]
    energy = trend = daily_trend = None
    if "statistics.read" in granted:

        def observations(begin, finish):
            return (
                select(EnergyRecord)
                .where(
                    EnergyRecord.station_id.in_(select(stock.c.id)),
                    EnergyRecord.eligible.is_(True),
                    EnergyRecord.day >= begin,
                    EnergyRecord.day <= finish,
                )
                .subquery()
            )

        selected = observations(first, last)
        energy = []
        for row in db.execute(
            select(
                selected.c.source,
                func.sum(selected.c.kwh).label("kwh"),
                func.count().label("records"),
                func.count(func.distinct(tuple_(selected.c.station_id, selected.c.day))).label(
                    "days"
                ),
            )
            .group_by(selected.c.source)
            .order_by(selected.c.source)
        ):
            energy.append(
                PeriodEnergy(
                    source=row.source,
                    kwh=str(row.kwh),
                    records=row.records,
                    observed_station_days=row.days,
                    duplicate_station_days=(
                        0 if row.source.startswith(ORDER_PREFIX) else row.records - row.days
                    ),
                )
            )
        historical = observations(trend_first, point)
        bucket = cast(func.date_trunc("month", cast(historical.c.day, DateTime)), Date)
        sources = {}
        for row in db.execute(
            select(
                historical.c.source,
                bucket.label("month"),
                func.sum(historical.c.kwh).label("kwh"),
                func.count().label("records"),
            )
            .group_by(historical.c.source, bucket)
            .order_by(historical.c.source, bucket)
        ):
            sources.setdefault(row.source, {})[row.month] = row
        trend = [
            TrendStream(
                source=source,
                months=[
                    MonthObservation(
                        month=month,
                        kwh=str(values[month].kwh) if month in values else None,
                        records=values[month].records if month in values else 0,
                    )
                    for month in months
                ],
            )
            for source, values in sources.items()
        ]
        if include_daily_trend:
            begin = point - timedelta(days=29)
            daily = observations(begin, point)
            by_source = {}
            for source, day, kwh in db.execute(
                select(daily.c.source, daily.c.day, func.sum(daily.c.kwh))
                .group_by(daily.c.source, daily.c.day)
                .order_by(daily.c.source, daily.c.day)
            ):
                by_source.setdefault(source, {})[day] = str(kwh)
            days = [begin + timedelta(days=index) for index in range(30)]
            daily_trend = [
                DailyTrendStream(
                    source=source,
                    days=[DayObservation(day=day, kwh=values.get(day)) for day in days],
                )
                for source, values in by_source.items()
            ]
    approval_trend = None
    if "applications.read" in granted:
        local = func.timezone("Asia/Shanghai", ApprovalAction.created_at)
        decided = cast(func.date_trunc("month", local), Date)
        decisions = {
            (row.month, row.action): row.count
            for row in db.execute(
                select(decided.label("month"), ApprovalAction.action, func.count().label("count"))
                .join(StationApplication, StationApplication.id == ApprovalAction.application_id)
                .where(
                    StationApplication.station_id.in_(select(stock.c.id)),
                    StationApplication.kind == "access",
                    ApprovalAction.action.in_(["approve", "reject"]),
                    ApprovalAction.created_at >= datetime_start(trend_first),
                    ApprovalAction.created_at < datetime_start(last_day_after(point)),
                )
                .group_by(decided, ApprovalAction.action)
            )
        }
        approval_trend = []
        for month in months:
            ok, no = decisions.get((month, "approve"), 0), decisions.get((month, "reject"), 0)
            approval_trend.append(
                ApprovalMonth(
                    month=month,
                    approved=ok,
                    rejected=no,
                    rate_pct=format((Decimal(ok) * 100 / (ok + no)).quantize(Decimal("0.1")), "f")
                    if ok + no
                    else None,
                )
            )
    offline_stations = db.scalar(
        select(func.count())
        .select_from(Station)
        .where(Station.id.in_(select(stock.c.id)), Station.site_state == "offline")
    )
    connector_state = displayed_status()
    group = case(
        *[(connector_state.in_(states), key) for key, states in CONNECTOR_GROUPS.items()],
        else_="unknown",
    )
    connector_counts = dict(
        db.execute(
            select(group, func.count())
            .join(Equipment, Equipment.id == Connector.equipment_id)
            .where(Equipment.station_id.in_(select(stock.c.id)))
            .group_by(group)
        ).all()
    )
    equipment_query = (
        select(
            Equipment.equipment_type,
            func.count(Equipment.id),
            func.sum(Equipment.power_kw),
            func.sum(Equipment.power_kw).filter(stock.c.station_type == "charging"),
        )
        .join(stock, stock.c.id == Equipment.station_id)
        .group_by(Equipment.equipment_type)
    )
    if filters.equipment_type and filters.equipment_type not in {"swapping", "charging"}:
        equipment_query = equipment_query.where(Equipment.equipment_type == filters.equipment_type)
    equipment_stock = db.execute(equipment_query).all()
    equipment_types = {kind or "unknown": count for kind, count, _, _ in equipment_stock}
    charging_powers = [charging for _, _, _, charging in equipment_stock if charging is not None]
    return OperationsDashboard(
        period=period,
        period_date=point,
        start_date=first,
        end_date=last,
        start_at=start.isoformat(),
        end_at=end.isoformat(),
        current_stations=total,
        current_equipment=sum(equipment_types.values()),
        current_equipment_power_kw=str(
            sum((power for _, _, power, _ in equipment_stock), Decimal("0.00"))
        ),
        charging_equipment_power_kw=str(sum(charging_powers)) if charging_powers else None,
        equipment_types=equipment_types,
        operators_with_stations=db.scalar(select(func.count(func.distinct(stock.c.operator_id)))),
        approved_company_records=db.scalar(
            select(func.count(func.distinct(Registration.operator_id))).where(
                Registration.operator_id.in_(select(stock.c.operator_id)),
                Registration.status == "approved",
            )
        )
        if "companies.read" in granted
        else None,
        statuses=groups(stock.c.status),
        station_types=groups(stock.c.station_type),
        districts=groups(stock.c.district),
        approvals=approvals,
        orders=streams,
        energy=energy,
        trend_start_date=trend_first,
        trend_end_date=point,
        energy_trend=trend,
        daily_energy_trend=daily_trend,
        approval_trend=approval_trend,
        offline_stations=offline_stations or 0,
        connectors=sum(connector_counts.values()),
        connector_states={key: connector_counts.get(key, 0) for key in CONNECTOR_GROUPS},
    )
