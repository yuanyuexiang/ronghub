"""Read-only Jiangsu charging data adapter for the first customer operator."""

import json
import time
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Annotated
from zoneinfo import ZoneInfo

import httpx
from pydantic import BaseModel, Field, StringConstraints, ValidationError

from app import device_metadata, station_metadata
from app.charging_wire import ChargingWire
from app.config import ChargingIntegration

BEIJING = ZoneInfo("Asia/Shanghai")
USAGE = {1: "public", 2: "other", 3: "community_shared", 255: "other"}
CONSTRUCTION = {
    101: "public_institution",
    103: "transit",
    104: "fuel_station",
    106: "highway",
    201: "public_institution",
    202: "public_institution",
    203: "enterprise",
    204: "bus_depot",
    207: "taxi_site",
    208: "transit",
    301: "residential",
    255: "other",
}
SITE_STATE = {0: "unknown", 1: "constructing", 5: "offline", 6: "maintenance", 50: "normal"}
EQUIPMENT_TYPE = {1: "dc", 2: "ac", 3: "ac_dc"}
CONNECTOR_TYPE = {
    1: "家用插座（模式 2）",
    2: "交流接口插座",
    3: "交流接口插头",
    4: "直流接口枪头",
    5: "无线充电座",
}
ERRORS = {
    "connection": "客户接口连接失败，请核对测试地址、证书和访问白名单",
    "busy": "客户接口暂不可用，请稍后重试",
    "auth": "客户接口鉴权失败，请核对调用方编号及凭据",
    "station_access": "客户接口返回企业未授权，请供数方开通该渠道的场站查询权限",
    "signature": "客户接口响应签名校验失败，请核对签名口径",
    "payload": "客户接口响应格式不符合约定",
    "pagination": "客户接口分页结果不完整或编号重复",
    "binding": "客户数据源与运营商绑定不一致或企业已停用",
    "demo_binding": "该运营商已绑定客户接口，请使用客户接口同步",
    "disabled": "客户接口数据源未启用或配置已变更",
    "empty_inventory": "未找到符合授权范围的场站，请核对上游运营商编号和区县映射",
    "invalid_inventory": "场站或设备数据不完整，请供数方核对必填字段和数据格式",
    "source_conflict": "数据源归属与现有台账绑定冲突，请核对上游运营商编号和接口地址",
    "active": "该客户数据源已有同步任务在执行，请等待完成",
    "identity": "来源设备或充电接口的归属发生变化，请核对后重新同步",
}


class ChargingSyncError(Exception):
    def __init__(self, code: str):
        super().__init__(ERRORS[code])
        self.code = code
        self.retryable = code in {"connection", "busy", "pagination"}


class TokenExpired(Exception):
    pass


class ChargingClient:
    def __init__(self, config: ChargingIntegration, http: httpx.Client, trace=None):
        self.trace = trace
        self.config = config
        self.http = http
        self.wire = ChargingWire(
            config.sig_secret.get_secret_value().encode(),
            config.data_secret.get_secret_value().encode(),
            config.data_iv.get_secret_value().encode(),
        )
        self.token = ""
        self.expires_at = 0.0
        self.stamp = ""
        self.sequence = 0

    def _sign(self, value: str) -> str:
        return self.wire.sign(value)

    def _envelope(self, payload: dict) -> dict:
        stamp = datetime.now(BEIJING).strftime("%Y%m%d%H%M%S")
        self.sequence = self.sequence + 1 if stamp == self.stamp else 1
        self.stamp = stamp
        if self.sequence > 9999:
            raise ChargingSyncError("busy")
        sequence = f"{self.sequence:04d}"
        operator = self.config.client_operator_id
        data = self.wire.encrypt(payload)
        return {
            "OperatorID": operator,
            "Data": data,
            "TimeStamp": stamp,
            "Seq": sequence,
            "Sig": self._sign(operator + data + stamp + sequence),
        }

    def _post(self, endpoint: str, payload: dict, token: str = "") -> dict:
        envelope = self._envelope(payload)
        if self.trace:
            self.trace.begin(self.config, endpoint, envelope, payload, token)
        try:
            return self._send(endpoint, envelope, token)
        except TokenExpired:
            if self.trace:
                self.trace.finish(ChargingSyncError("auth"))
            raise
        finally:
            if self.trace and self.trace.current:
                self.trace.elapsed = int((time.monotonic() - self.trace.started) * 1000)

    def _send(self, endpoint: str, envelope: dict, token: str) -> dict:
        url = self.config.base_url.rstrip("/") + "/" + endpoint
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        try:
            with self.http.stream(
                "POST", url, json=envelope, headers=headers
            ) as res:
                if self.trace:
                    self.trace.response(res.status_code)
                    if not res.is_success:
                        # Bound error bodies as well. Never retain arbitrary HTML or headers.
                        try:
                            error_body = bytearray()
                            for chunk in res.iter_bytes(chunk_size=16384):
                                error_body.extend(chunk)
                                if len(error_body) > 65536:
                                    break
                            else:
                                self.trace.reply = json.loads(error_body)
                        except (ValueError, RecursionError, httpx.RequestError):
                            pass
                if token and res.status_code == 401:
                    raise TokenExpired
                if res.status_code in {401, 403}:
                    raise ChargingSyncError("auth")
                if res.status_code == 429 or res.status_code >= 500:
                    raise ChargingSyncError("busy")
                if not res.is_success:
                    raise ChargingSyncError("payload")
                body = bytearray()
                for chunk in res.iter_bytes(chunk_size=65536):
                    body.extend(chunk)
                    if len(body) > 8 * 1024 * 1024:
                        raise ChargingSyncError("payload")
        except httpx.RequestError as error:
            raise ChargingSyncError("connection") from error
        try:
            reply = json.loads(body)
            if self.trace:
                self.trace.reply = reply
            ret = reply["Ret"]
            if type(ret) is not int:
                raise ValueError
            if ret == 4002 and token:
                raise TokenExpired
            if ret in {4001, 4002}:
                raise ChargingSyncError("auth")
            if ret in {-1, 500}:
                raise ChargingSyncError("busy")
            if ret != 0:
                raise ChargingSyncError("payload")
            data, message, signature = reply["Data"], reply["Msg"], reply["Sig"]
            if not all(isinstance(value, str) for value in (data, message, signature)):
                raise ValueError
            # Confirm the provider's response signing convention against its test vectors.
            if not self.wire.matches(f"{ret}{message}{data}", signature):
                raise ChargingSyncError("signature")
            decoded = self.wire.decrypt(data)
            if self.trace:
                self.trace.decoded = decoded
            return decoded
        except (KeyError, TypeError, ValueError) as error:
            raise ChargingSyncError("payload") from error

    def _authenticate(self) -> None:
        reply = self._post(
            "query_token",
            {
                "OperatorID": self.config.client_operator_id,
                "OperatorSecret": self.config.operator_secret.get_secret_value(),
            },
        )
        token, ttl = reply.get("AccessToken"), reply.get("TokenAvailableTime")
        if (
            reply.get("OperatorID") != self.config.client_operator_id
            or type(reply.get("SuccStat")) is not int
            or reply["SuccStat"] != 0
            or not isinstance(token, str)
            or not token
            or len(token) > 4096
            or not token.isascii()
            or any(not 33 <= ord(c) <= 126 for c in token)
            or type(ttl) is not int
            or not 0 < ttl <= 31_536_000
        ):
            raise ChargingSyncError("auth")
        self.token = token
        self.expires_at = time.monotonic() + max(0, ttl - 5)

    def query(self, endpoint: str, payload: dict) -> dict:
        if not self.token or time.monotonic() >= self.expires_at:
            self._authenticate()
        try:
            return self._post(endpoint, payload, self.token)
        except TokenExpired:
            self._authenticate()
            try:
                return self._post(endpoint, payload, self.token)
            except TokenExpired as error:
                raise ChargingSyncError("auth") from error


Identifier = Annotated[
    str, StringConstraints(min_length=1, max_length=60, pattern=r"^[^\x00-\x20\x7f]+$")
]
Name = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=150, pattern=r"^[^\x00-\x1f\x7f]+$"
    ),
]


class ConnectorRecord(BaseModel):
    ConnectorID: Identifier
    ConnectorName: Name
    ConnectorType: int


class EquipmentRecord(BaseModel):
    EquipmentID: Identifier
    EquipmentName: Name
    EquipmentType: int
    EquipmentModel: str | None = None
    ProductionDate: str | None = None
    Power: Decimal = Field(ge=0, max_digits=12, decimal_places=2)
    ConnectorInfos: list[ConnectorRecord]


class StationRecord(BaseModel):
    StationID: Identifier
    StationName: Name
    Address: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=255, pattern=r"^[^\x00-\x1f\x7f]+$"
        ),
    ]
    StationTel: str | None = None
    ServiceTel: str | None = None
    StationType: int
    StationStatus: int
    Construction: int
    StationLng: Decimal | None = None
    StationLat: Decimal | None = None
    ParkNums: int | None = Field(default=None, ge=0, le=2_147_483_647)
    OpenForBusinessDate: str | None = None
    BusineHours: str | None = None
    ParkFree: int | None = None
    ParkFee: str | None = None
    EquipmentInfos: list[EquipmentRecord]

    def normalized(self, district: str) -> dict:
        equipment = []
        for item in self.EquipmentInfos:
            device = {
                "external_id": item.EquipmentID,
                "name": item.EquipmentName,
                "power_kw": item.Power,
                "equipment_type": EQUIPMENT_TYPE.get(item.EquipmentType),
                "connectors": [
                    {
                        "external_id": gun.ConnectorID,
                        "name": gun.ConnectorName,
                        "interface_type": CONNECTOR_TYPE.get(gun.ConnectorType),
                        "status": "unknown",
                    }
                    for gun in item.ConnectorInfos
                ],
            }
            if item.EquipmentModel:
                device["model_name"] = item.EquipmentModel
            if item.ProductionDate and item.ProductionDate != "0000-00-00":
                device["manufactured_on"] = item.ProductionDate
            device_metadata.equipment_values(device)
            equipment.append(device)
        power = sum((item.Power for item in self.EquipmentInfos), Decimal(0))
        if power > Decimal("9999999999.99"):
            raise ValueError("Station power is out of range")
        record = {
            "external_id": self.StationID,
            "name": self.StationName,
            "district": district,
            "address": self.Address,
            "power_kw": power,
            "station_type": "charging",
            "usage_type": USAGE.get(self.StationType, "unknown"),
            "construction_site": CONSTRUCTION.get(self.Construction, "unknown"),
            "site_state": SITE_STATE.get(self.StationStatus, "unknown"),
            "source_sync_state": "active",
            "equipment": equipment,
        }
        if self.StationLng is not None or self.StationLat is not None:
            record.update(
                longitude=self.StationLng, latitude=self.StationLat, coordinate_system="gcj02"
            )
        if self.ParkNums:
            record["parking_spaces"] = self.ParkNums
        if self.ServiceTel or self.StationTel:
            record["station_contact_phone"] = self.ServiceTel or self.StationTel
        if self.OpenForBusinessDate and self.OpenForBusinessDate != "0000-00-00":
            record["commissioned_on"] = self.OpenForBusinessDate
        if self.BusineHours:
            record["business_hours"] = self.BusineHours
        if self.ParkFree in {0, 1}:
            record["parking_fee_type"] = "free" if self.ParkFree == 1 else "paid"
        if self.ParkFee:
            record["parking_fee_description"] = self.ParkFee
        station_metadata.values(record)
        return record


@dataclass
class StationPull:
    records: list[dict]
    excluded: int
    invalid: int


def pull_stations(
    config: ChargingIntegration, client: ChargingClient, since: datetime | None
) -> StationPull:
    result = StationPull([], 0, 0)
    expected = None
    received = 0
    station_ids, equipment_ids, connector_ids = set(), set(), set()
    page = 1
    while True:
        payload = {"PageNo": page, "PageSize": config.page_size}
        if since is not None:
            payload["LastQueryTime"] = since.astimezone(BEIJING).strftime("%Y-%m-%d %H:%M:%S")
        data = client.query("query_stations_info", payload)
        if "SuccStat" in data:
            status = data["SuccStat"]
            if type(status) is not int:
                raise ChargingSyncError("payload")
            if status != 0:
                code = (
                    "station_access" if data.get("FailReasonMsg") == "企业未授权" else "payload"
                )
                raise ChargingSyncError(code)
        number, pages, total = (data.get(key) for key in ("PageNo", "PageCount", "ItemSize"))
        rows = data.get("StationInfos")
        if any(type(value) is not int for value in (number, pages, total)) or not isinstance(
            rows, list
        ):
            raise ChargingSyncError("pagination")
        if expected is None:
            expected = (pages, total)
        if (
            (pages, total) != expected
            or pages < 0
            or total < 0
            or pages > config.max_pages
            or len(rows) > config.page_size
            or (number != page and not (page == 1 and number == pages == total == 0))
            or (bool(total) != bool(rows))
            or (total and pages < page)
            or (not total and pages > 1)
            or received + len(rows) > total
        ):
            raise ChargingSyncError("pagination")
        trace = getattr(client, "trace", None)
        for index, row in enumerate(rows, 1):
            if not isinstance(row, dict) or any(
                not isinstance(row.get(key), str) or not row[key].strip()
                for key in ("OperatorID", "CountryCode", "AreaCode", "StationID")
            ):
                result.invalid += 1
                if trace:
                    trace.parsed_row(index, reason="跳过 · 缺少场站编号或归属信息")
                continue
            station_key = (row["OperatorID"], row["StationID"])
            if station_key in station_ids:
                raise ChargingSyncError("pagination")
            station_ids.add(station_key)
            district = config.area_codes.get(row["AreaCode"])
            if (
                row["OperatorID"] != config.upstream_operator_id
                or row["CountryCode"] != "CN"
                or not district
            ):
                if trace:
                    trace.parsed_row(index, reason="跳过 · 超出运营商或区县授权范围")
                result.excluded += 1
                continue
            try:
                station = StationRecord.model_validate(row)
                record = station.normalized(district)
            except (ValidationError, ValueError) as error:
                if trace:
                    field = ""
                    if isinstance(error, ValidationError):
                        field = " · " + ".".join(map(str, error.errors(include_input=False)[0]["loc"]))
                    trace.parsed_row(index, reason="跳过 · 场站或设备字段无效" + field)
                result.invalid += 1
                continue
            devices = [item.EquipmentID for item in station.EquipmentInfos]
            guns = [
                gun.ConnectorID for item in station.EquipmentInfos for gun in item.ConnectorInfos
            ]
            if (
                equipment_ids.intersection(devices)
                or connector_ids.intersection(guns)
                or len(devices) != len(set(devices))
                or len(guns) != len(set(guns))
            ):
                raise ChargingSyncError("pagination")
            equipment_ids.update(devices)
            connector_ids.update(guns)
            if trace:
                trace.parsed_row(index, record=record)
            result.records.append(record)
        received += len(rows)
        if page >= pages:
            if received != total:
                raise ChargingSyncError("pagination")
            return result
        page += 1
