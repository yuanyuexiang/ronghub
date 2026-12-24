"""Resolve approved outbound connections and protect submitted credentials."""

import hashlib
import json
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError, field_validator
from sqlalchemy import func, select

from app.config import ChargingIntegration, settings
from app.models import (
    ChargingInterface,
    ChargingInterfaceChange,
    ChargingPullHistory,
    Operator,
    PullSettings,
    Station,
    SyncTask,
)

CREDENTIALS = ("operator_secret", "sig_secret", "data_secret", "data_iv")


class InterfaceSubmission(BaseModel):
    model_config = ConfigDict(hide_input_in_errors=True, str_strip_whitespace=True)

    version: int = Field(ge=0)
    base_url: str | None = Field(default=None, min_length=10, max_length=1000)
    client_operator_id: str = Field(pattern=r"^[A-Z0-9]{9}$")
    upstream_operator_id: str = Field(pattern=r"^[A-Z0-9]{9}$")
    contact_name: str = Field(min_length=1, max_length=80)
    contact_phone: str = Field(min_length=5, max_length=80)
    operator_secret: SecretStr | None = Field(default=None, min_length=1, max_length=256)
    sig_secret: SecretStr | None = Field(default=None, min_length=1, max_length=256)
    data_secret: SecretStr | None = None
    data_iv: SecretStr | None = None

    @field_validator("base_url", *CREDENTIALS, mode="before")
    @classmethod
    def keep_when_empty(cls, value):
        return None if value == "" else value

    @field_validator("operator_secret", "sig_secret", "data_secret", "data_iv")
    @classmethod
    def secret_length(cls, value, info):
        if value is None:
            return None
        secret = value.get_secret_value()
        if not secret.strip() or (
            info.field_name in {"data_secret", "data_iv"} and len(secret.encode()) != 16
        ):
            raise ValueError("认证和签名密钥不能为空，数据密钥与初始向量须各为 16 字节")
        return value

    @field_validator("base_url")
    @classmethod
    def service_address(cls, value):
        if value is None:
            return None
        message = "请输入供数方提供的完整 HTTP 或 HTTPS 接口地址"
        try:
            url = urlsplit(value)
            port = url.port
        except ValueError:
            raise ValueError(message) from None
        # Registration does not grant access. Only candidate() resolves a network target.
        if (
            url.scheme not in {"https", "http"}
            or not url.hostname
            or url.username is not None
            or len(url.netloc) > 265
            or port == 0
            or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in value)
            or any(char in value for char in "\\?#")
        ):
            raise ValueError(message)
        return value.rstrip("/")


class CompleteSubmission(InterfaceSubmission):
    base_url: str = Field(min_length=10, max_length=1000)
    operator_secret: SecretStr = Field(min_length=1, max_length=256)
    sig_secret: SecretStr = Field(min_length=1, max_length=256)
    data_secret: SecretStr
    data_iv: SecretStr


def saved_fields(row: PullSettings | None, operator_id: int) -> dict:
    if not row:
        pilot = legacy_config(operator_id)
        return pilot.model_dump(include={"base_url", *CREDENTIALS}) if pilot else {}
    box = crypto_box()
    if not box:
        return {}
    try:
        payload = json.loads(box.decrypt(row.sealed_config.encode()))
        return {k: payload[k] for k in ("base_url", *CREDENTIALS)}
    except (InvalidToken, ValueError, TypeError, KeyError):
        return {}


def complete_submission(body, row, operator_id: int) -> CompleteSubmission:
    values = saved_fields(row, operator_id)
    values.update(body.model_dump(exclude_none=True))
    try:
        return CompleteSubmission.model_validate(values)
    except ValidationError:
        raise HTTPException(422, "请补全完整接口地址和四项接口凭据") from None


def crypto_box() -> Fernet | None:
    key = settings.charging_interface_key
    if not key:
        return None
    try:
        return Fernet(key.get_secret_value().encode())
    except ValueError:
        return None


def validate_cloud_pull() -> None:
    """Fail deployment before service interruption, without contacting a provider."""
    endpoints = settings.charging_interface_endpoints
    if not crypto_box() or not endpoints or settings.is_loopback_demo():
        raise ValueError("Missing or invalid cloud pull configuration")
    urls = set()
    for item in endpoints.values():
        address = InterfaceSubmission.service_address(item.base_url)
        if urlsplit(address).scheme == "http" and not item.allow_http:
            raise ValueError("HTTP requires explicit approval for this endpoint")
        if address in urls:
            raise ValueError("Each approved URL must resolve to one channel")
        urls.add(address)


def seal(body: CompleteSubmission) -> str:
    box = crypto_box()
    if not box:
        raise HTTPException(503, "当前环境尚未启用接口配置")
    payload = {
        "base_url": body.base_url,
        "operator_secret": body.operator_secret.get_secret_value(),
        "sig_secret": body.sig_secret.get_secret_value(),
        "data_secret": body.data_secret.get_secret_value(),
        "data_iv": body.data_iv.get_secret_value(),
    }
    return box.encrypt(json.dumps(payload).encode()).decode()


def service_origin(address: str) -> str:
    url = urlsplit(address)
    return f"{url.scheme}://{url.netloc}"


def legacy_config(operator_id: int) -> ChargingIntegration | None:
    pilot = settings.charging_integration
    return pilot if pilot and pilot.local_operator_id == operator_id else None


def endpoint_policy(address: str):
    """Only exact deployment-approved URLs are eligible for a network connection."""
    pilot = settings.charging_integration
    if pilot and pilot.base_url.rstrip("/") == address:
        return pilot.channel, pilot
    for channel, policy in (settings.charging_interface_endpoints or {}).items():
        if policy.base_url.rstrip("/") == address:
            return channel, policy
    return None


def candidate(row: PullSettings) -> ChargingIntegration | None:
    box = crypto_box()
    if not box:
        return None
    try:
        payload = json.loads(box.decrypt(row.sealed_config.encode()))
        policy = endpoint_policy(payload["base_url"])
        if not policy:
            return None
        channel, endpoint = policy
        local_http = (
            isinstance(endpoint, ChargingIntegration) and endpoint.allow_http_for_local_demo
        )
        if local_http and not settings.is_loopback_demo():
            return None
        return ChargingIntegration(
            **payload,
            channel=channel,
            area_codes=endpoint.area_codes,
            allow_http=endpoint.allow_http,
            allow_http_for_local_demo=local_http,
            local_operator_id=row.operator_id,
            client_operator_id=row.client_operator_id,
            upstream_operator_id=row.upstream_operator_id,
        )
    except (InvalidToken, ValidationError, ValueError, KeyError):
        return None


def destination_issue(row: PullSettings) -> str:
    """Give a safe correction without disclosing the endpoint list, path or keys."""
    if not crypto_box():
        return "平台未配置拉取凭据加密密钥，请联系管理员。"
    values = saved_fields(row, row.operator_id)
    if not values:
        return "无法读取已保存的接口凭据，请重新填写完整地址和四项凭据。"
    policy = endpoint_policy(values["base_url"])
    if not policy:
        return "完整接口地址未匹配平台授权清单，请核对地址、端口和路径，或联系管理员配置该地址及区县映射。"
    _, endpoint = policy
    if urlsplit(values["base_url"]).scheme == "http" and not endpoint.allow_http:
        return "平台尚未允许访问该 HTTP 接口，请联系管理员核对该地址的访问授权。"
    return "接口配置不可用，请核对运营商编号和凭据。"


def pending_verification(db, row):
    return db.scalar(
        select(SyncTask)
        .where(
            SyncTask.operator_id == row.operator_id,
            SyncTask.purpose == "verify",
            SyncTask.config_version == row.version,
        )
        .order_by(SyncTask.id.desc())
        .limit(1)
    )


def policy_hash(config: ChargingIntegration) -> str:
    policy = [
        config.base_url,
        config.source,
        config.area_codes,
        config.allow_http_for_local_demo or config.allow_http,
    ]
    return hashlib.sha256(json.dumps(policy, sort_keys=True).encode()).hexdigest()


def source_conflicts(db, config: ChargingIntegration) -> bool:
    pilot = settings.charging_integration
    if (
        pilot
        and pilot.source == config.source
        and pilot.local_operator_id != config.local_operator_id
    ):
        return True
    for model, source_column in (
        (ChargingInterface, ChargingInterface.approved_source),
        (ChargingPullHistory, ChargingPullHistory.source),
        (Station, Station.source),
        (SyncTask, SyncTask.source),
    ):
        if model is SyncTask:
            query = select(SyncTask.operator_id).where(SyncTask.purpose == "inventory")
        else:
            query = select(model.operator_id)
        if (
            db.scalar(
                query.where(
                    source_column == config.source, model.operator_id != config.local_operator_id
                ).limit(1)
            )
            is not None
        ):
            return True
    return False


def configured_source(db, operator_id: int) -> str | None:
    """Use the current or previously approved source for inventory display."""
    row = db.get(ChargingInterface, operator_id)
    if row and row.approved_source:
        return row.approved_source
    pilot = legacy_config(operator_id)
    return pilot.source if pilot else None


def sync_config(db, operator_id: int, source: str, purpose: str, version: int | None):
    company = db.get(Operator, operator_id)
    if not company or not company.enabled:
        return None
    row = db.get(ChargingInterface, operator_id)
    if purpose in {"inventory", "orders", "status"} and (not row or not row.approved_source):
        pilot = legacy_config(operator_id)
        return pilot if version is None and pilot and pilot.source == source else None
    if purpose == "verify":
        row = db.get(ChargingInterfaceChange, operator_id) or row
    if not row or row.version != version:
        return None
    config = candidate(row)
    if not config or source != config.source or row.policy_hash != policy_hash(config):
        return None
    if purpose == "verify":
        return config if row.status == "pending" else None
    return config if row.status == "approved" and row.approved_source == source else None


def own_inventory_binding(db, operator_id):
    source = configured_source(db, operator_id)
    if not source:
        return None
    row = db.get(ChargingInterface, operator_id)
    version = row.version if row and row.approved_source else None
    if sync_config(db, operator_id, source, "inventory", version):
        return source, version
    return None


def last_inventory_success(db, operator_id: int, source: str):
    return db.scalar(
        select(func.max(SyncTask.completed_at)).where(
            SyncTask.operator_id == operator_id,
            SyncTask.source == source,
            SyncTask.purpose == "inventory",
            SyncTask.status == "succeeded",
        )
    )
