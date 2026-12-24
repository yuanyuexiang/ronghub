"""Validate allowlisted customer observations and apply them to the existing ledger."""

import re
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from hashlib import sha256
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    Field,
    StrictInt,
    StringConstraints,
    ValidationError,
    field_validator,
    model_validator,
)
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from app import faults, orders
from app.customer_charging import BEIJING, SITE_STATE
from app.energy_rollup import ORDER_PREFIX
from app.models import Connector, EnergyRecord, Equipment, FaultEvent, Station, now

PushMethod = Literal[
    "notification_stationStatus",
    "notification_alarmInfo",
    "notification_orderInfo",
    "notification_stationInfo",
]
METHODS = (
    "notification_stationStatus",
    "notification_alarmInfo",
    "notification_orderInfo",
    "notification_stationInfo",
)
IDENTITY = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
CONNECTOR_STATES = {
    0: "offline",
    1: "available",
    2: "occupied",
    3: "charging",
    4: "reserved",
    255: "fault",
}


class PushDataError(ValueError):
    pass


class UnboundStation(PushDataError):
    """One or more station IDs are absent from the permitted inventory."""


def source_time(value: str) -> datetime:
    try:
        result = datetime.strptime(value, "%Y-%m-%d %H:%M:%S").replace(tzinfo=BEIJING)
    except ValueError:
        raise PushDataError("业务时间格式错误") from None
    if result.year < 1900 or result > now() + timedelta(minutes=5):
        raise PushDataError("业务时间超出有效范围")
    return result


class ConnectorStatus(BaseModel):
    ConnectorID: IDENTITY
    Status: Literal[0, 1, 2, 3, 4, 255]
    Time_stamp: int = Field(ge=0, le=253402300799)
    CurrentA: Decimal | None = Field(default=None, max_digits=12)
    VoltageA: Decimal | None = Field(default=None, max_digits=12)
    SOC: Decimal | None = Field(default=None, ge=0, le=100, decimal_places=1)

    def observed_at(self):
        stamp = datetime.fromtimestamp(self.Time_stamp, UTC)
        if stamp > now() + timedelta(minutes=5):
            raise PushDataError("设备采集时间超出有效范围")
        return stamp


class Alarm(BaseModel):
    ConnectorID: IDENTITY
    Alert_time: str = Field(max_length=19)
    Alert_code: int = Field(ge=0, le=1000000)
    Status: Literal[0, 1] = 0


class Order(BaseModel):
    OperatorID: str = Field(pattern=r"^[A-Z0-9]{9}$")
    ConnectorID: IDENTITY
    StartChargeSeq: IDENTITY
    StartTime: str = Field(max_length=19)
    EndTime: str = Field(max_length=19)
    Elect: Decimal = Field(ge=0, max_digits=18, decimal_places=6)
    Money: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=2)

    @model_validator(mode="after")
    def chronological(self):
        if source_time(self.EndTime) < source_time(self.StartTime):
            raise ValueError("Order end precedes start")
        return self


class StationChange(BaseModel):
    StationID: IDENTITY
    OperatorID: str | None = Field(default=None, pattern=r"^[A-Z0-9]{9}$")
    StationStatus: StrictInt | None = None
    StationTel: str | None = Field(default=None, max_length=80)
    ServiceTel: str | None = Field(default=None, max_length=80)
    BusineHours: str | None = Field(default=None, max_length=255)
    ParkFree: Literal[0, 1] | None = None
    ParkFee: str | None = Field(default=None, max_length=500)

    @field_validator("StationStatus")
    @classmethod
    def known_status(cls, value):
        if value is not None and value not in SITE_STATE:
            raise ValueError("Unsupported station status")
        return value


class StatusData(BaseModel):
    ConnectorStatusInfo: ConnectorStatus


class AlarmData(BaseModel):
    AlarmInfos: list[Alarm] = Field(min_length=1, max_length=100)


class OrderData(BaseModel):
    OrderInfo: Order


class StationData(BaseModel):
    StationInfo: list[StationChange] = Field(min_length=1, max_length=100)


PUSH_MODELS = dict(zip(METHODS, (StatusData, AlarmData, OrderData, StationData), strict=True))


def normalize_station_notification(body: dict) -> dict:
    """Keep the batch format and adapt the provider's single-station envelope."""
    item = body.get("StationInfo")
    if not isinstance(item, dict):
        return body
    outer, inner = body.get("StationID"), item.get("StationID")
    if "StationID" in body and outer != inner:
        # Only this channel envelope uses the pull ledger ID outside and a station
        # code inside. Never try a different ID if the ledger lookup fails.
        channel = body.get("ChannelID")
        if not (
            isinstance(outer, str)
            and re.fullmatch(r"[0-9]{19}", outer)
            and isinstance(inner, str)
            and re.fullmatch(r"[0-9]{10}", inner)
            and isinstance(channel, str)
            and channel.strip()
            and channel == item.get("channelId")
            and item.get("OperatorID")
        ):
            raise PushDataError("场站内外层编号不一致，请核对渠道、运营商和场站编号")
        item = {**item, "StationID": outer}
    return {"StationInfo": [item]}


def validation_message(error: ValidationError) -> str:
    # Only report schema field names and array indices, never payloads or exception text.
    issue = error.errors(include_input=False, include_context=False, include_url=False)[0]
    location = issue["loc"]
    path = "".join(f"[{key}]" if isinstance(key, int) else f".{key}" for key in location)
    field = path.lstrip(".") or "报文正文"
    if issue["type"] == "missing":
        return f"缺少必填字段 {field}"
    hint = {
        "StationStatus": "须为 0、1、5、6 或 50",
        "Time_stamp": "须为秒级时间戳",
        "SOC": "须在 0 到 100 之间，最多一位小数",
    }.get(location[-1] if location else None)
    if not hint:
        hint = {
            "list_type": "须为对象或数组" if field == "StationInfo" else "须为数组",
            "model_type": "须为对象",
            "literal_error": "取值不在协议范围内",
            "string_type": "须为字符串",
        }.get(issue["type"], "校验失败")
    return f"{field} {hint}"


def business_refs(data):
    if isinstance(data, StatusData):
        return [data.ConnectorStatusInfo.ConnectorID]
    if isinstance(data, AlarmData):
        return list(dict.fromkeys(item.ConnectorID for item in data.AlarmInfos))[:5]
    if isinstance(data, OrderData):
        order = data.OrderInfo
        order_hint = "**" + order.StartChargeSeq[-4:] if len(order.StartChargeSeq) > 4 else "****"
        return [order.ConnectorID, order_hint]
    return [item.StationID for item in data.StationInfo][:5]


def scoped_stations(channel):
    return (
        Station.operator_id == channel.operator_id,
        Station.source == channel.source,
        Station.district.in_(channel.districts),
    )


def connector_targets(db, channel, ids, *, lock=False):
    stmt = (
        select(Station, Equipment, Connector)
        .join(Equipment, Equipment.station_id == Station.id)
        .join(Connector, Connector.equipment_id == Equipment.id)
        .where(*scoped_stations(channel), Connector.external_id.in_(ids))
        .order_by(Station.id, Equipment.id, Connector.id)
    )
    rows = db.execute(stmt.with_for_update(of=Station) if lock else stmt).all()
    result = {row[2].external_id: row for row in rows}
    if len(result) != len(rows):
        raise PushDataError("授权台账中枪口编号重复，请核对设备绑定")
    if result.keys() != set(ids):
        raise PushDataError("授权台账中未找到枪口，请核对编号、授权范围和电站同步情况")
    return result


def station_targets(db, channel, ids, *, lock=False):
    stmt = (
        select(Station)
        .where(*scoped_stations(channel), Station.external_id.in_(ids))
        .order_by(Station.id)
    )
    rows = db.scalars(stmt.with_for_update() if lock else stmt).all()
    result = {row.external_id: row for row in rows}
    if len(ids) != len(set(ids)):
        raise PushDataError("本批次场站编号重复")
    if result.keys() != set(ids):
        raise UnboundStation("场站未获授权或未完成台账绑定")
    return result


def check_targets(db, channel, data):
    if isinstance(data, StatusData):
        data.ConnectorStatusInfo.observed_at()
        connector_targets(db, channel, [data.ConnectorStatusInfo.ConnectorID])
    elif isinstance(data, AlarmData):
        for alarm in data.AlarmInfos:
            source_time(alarm.Alert_time)
        connector_targets(db, channel, [alarm.ConnectorID for alarm in data.AlarmInfos])
    elif isinstance(data, OrderData):
        if data.OrderInfo.OperatorID != channel.upstream_operator_id:
            raise PushDataError("订单运营商编号和授权绑定不一致")
        connector_targets(db, channel, [data.OrderInfo.ConnectorID])
    else:
        if any(x.OperatorID not in (None, channel.upstream_operator_id) for x in data.StationInfo):
            raise PushDataError("场站运营商编号和授权绑定不一致")
        station_targets(db, channel, [x.StationID for x in data.StationInfo])


def apply_alarm(db, channel, target, data):
    station, equipment, connector = target
    observed = source_time(data.Alert_time)
    code = str(data.Alert_code)
    event = db.scalar(
        select(FaultEvent)
        .where(
            FaultEvent.station_id == station.id,
            FaultEvent.operator_id == channel.operator_id,
            FaultEvent.source == channel.source,
            FaultEvent.connector_external_id == data.ConnectorID,
            FaultEvent.fault_code == code,
        )
        .order_by(FaultEvent.started_at.desc(), FaultEvent.id.desc())
        .limit(1)
    )
    if event and observed < event.source_updated_at:
        return 0
    if data.Status == 1 and (not event or event.status != "active"):
        if event and observed == event.recovered_at:
            return 0
        raise PushDataError("恢复通知暂未匹配到对应告警")
    if event and event.status == "active":
        if data.Status == 0 and observed == event.source_updated_at:
            return 0
        external_id, started = event.external_id, event.started_at
    elif event and observed == event.source_updated_at:
        return 0
    else:
        external_id = (
            "push-" + sha256(f"{connector.id}:{code}:{observed.isoformat()}".encode()).hexdigest()
        )
        started = observed
    # A trigger and its recovery can share one second. Keep the lifecycle monotonic.
    updated = observed
    if data.Status == 1 and observed == event.source_updated_at:
        event.status = "recovered"
        event.recovered_at = observed
        event.version += 1
        event.synced_at = now()
        return 1
    result = faults.ingest(
        db,
        channel.source,
        channel.operator_id,
        station,
        [
            {
                "external_id": external_id,
                "equipment_external_id": equipment.external_id,
                "connector_external_id": connector.external_id,
                "fault_code": code,
                "status": "recovered" if data.Status else "active",
                "started_at": started,
                "recovered_at": observed if data.Status else None,
                "source_updated_at": updated,
            }
        ],
        is_demo=channel.source == "demo",
    )
    return result["changed"]


def order_energy_source(source):
    if len(source) <= 43:
        return f"{ORDER_PREFIX}{source}"
    return f"{ORDER_PREFIX}{source[:25]}-{sha256(source.encode()).hexdigest()[:16]}"


def order_energy_id(operator_id: int, sequence: str) -> str:
    return sha256(f"{operator_id}:{sequence}".encode()).hexdigest()


def apply_order(db, channel, target, data):
    station, equipment, connector = target
    started, ended = source_time(data.StartTime), source_time(data.EndTime)
    result = orders.ingest(
        db,
        channel.source,
        channel.operator_id,
        station,
        [
            {
                "external_id": data.StartChargeSeq,
                "equipment_external_id": equipment.external_id,
                "connector_external_id": connector.external_id,
                "status": "completed",
                "started_at": started,
                "ended_at": ended,
                "duration_seconds": int((ended - started).total_seconds()),
                "kwh": data.Elect,
                "amount": data.Money,
                "currency": "CNY" if data.Money is not None else None,
                "source_updated_at": ended,
            }
        ],
        is_demo=channel.source == "demo",
    )
    if not result["ignored_stale"]:
        db.execute(
            insert(EnergyRecord)
            .values(
                source=order_energy_source(channel.source),
                external_id=order_energy_id(channel.operator_id, data.StartChargeSeq),
                station_id=station.id,
                day=ended.date(),
                kwh=data.Elect,
                eligible=True,
            )
            .on_conflict_do_nothing(index_elements=["source", "external_id"])
        )
    return result["changed"]


def apply_message(db, channel, data, submitted_at):
    if isinstance(data, StatusData):
        status = data.ConnectorStatusInfo
        _, _, connector = connector_targets(db, channel, [status.ConnectorID], lock=True)[
            status.ConnectorID
        ]
        observed = status.observed_at()
        if connector.source_observed_at and observed <= connector.source_observed_at:
            return 0
        connector.status = CONNECTOR_STATES[status.Status]
        connector.source_observed_at = observed
        return 1
    if isinstance(data, AlarmData):
        targets = connector_targets(
            db, channel, [x.ConnectorID for x in data.AlarmInfos], lock=True
        )
        return sum(apply_alarm(db, channel, targets[x.ConnectorID], x) for x in data.AlarmInfos)
    if isinstance(data, OrderData):
        order = data.OrderInfo
        target = connector_targets(db, channel, [order.ConnectorID], lock=True)[order.ConnectorID]
        return apply_order(db, channel, target, order)
    targets = station_targets(db, channel, [x.StationID for x in data.StationInfo], lock=True)
    changed = 0
    for item in data.StationInfo:
        station = targets[item.StationID]
        if station.source_station_push_at and submitted_at <= station.source_station_push_at:
            continue
        if item.StationStatus is not None:
            station.site_state = SITE_STATE[item.StationStatus]
        if item.ServiceTel is not None or item.StationTel is not None:
            station.station_contact_phone = item.ServiceTel or item.StationTel or None
        if item.BusineHours is not None:
            station.business_hours = item.BusineHours or None
        if item.ParkFree == 1:
            station.parking_fee_type = "free"
        elif item.ParkFree == 0 and station.parking_fee_type == "free":
            station.parking_fee_type = None
        station.source_station_push_at = submitted_at
        changed += 1
    return changed
