"""Resolve approved outbound connections and protect submitted credentials."""

import hashlib
import json
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError, field_validator
from sqlalchemy import func, select

from app.config import ChargingIntegration, settings
from app.models import ChargingInterface, Operator, Station, SyncTask


class InterfaceSubmission(BaseModel):
    model_config = ConfigDict(hide_input_in_errors=True, str_strip_whitespace=True)

    version: int = Field(ge=0)
    base_url: str = Field(min_length=10, max_length=1000)
    client_operator_id: str = Field(pattern=r"^[A-Z0-9]{9}$")
    upstream_operator_id: str = Field(pattern=r"^[A-Z0-9]{9}$")
    contact_name: str = Field(min_length=1, max_length=80)
    contact_phone: str = Field(min_length=5, max_length=80)
    operator_secret: SecretStr = Field(min_length=1, max_length=256)
    sig_secret: SecretStr = Field(min_length=1, max_length=256)
    data_secret: SecretStr
    data_iv: SecretStr

    @field_validator("operator_secret", "sig_secret", "data_secret", "data_iv")
    @classmethod
    def secret_length(cls, value, info):
        secret = value.get_secret_value()
        if not secret.strip() or (
            info.field_name in {"data_secret", "data_iv"} and len(secret.encode()) != 16
        ):
            raise ValueError("认证和签名密钥不能为空，数据密钥与初始向量须各为 16 字节")
        return value

    @field_validator("base_url")
    @classmethod
    def service_address(cls, value):
        message = "请输入完整的服务地址，正式环境仅支持 HTTPS"
        try:
            url = urlsplit(value)
            port = url.port
        except ValueError:
            raise ValueError(message) from None
        schemes = {"https", "http"} if settings.is_loopback_demo() else {"https"}
        if (
            url.scheme not in schemes
            or not url.hostname
            or url.username is not None
            or len(url.netloc) > 265
            or port == 0
            or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in value)
            or any(char in value for char in "\\?#")
        ):
            raise ValueError(message)
        return value.rstrip("/")


def crypto_box() -> Fernet | None:
    key = settings.charging_interface_key
    if not key:
        return None
    try:
        return Fernet(key.get_secret_value().encode())
    except ValueError:
        return None


def seal(body: InterfaceSubmission) -> str:
    box = crypto_box()
    if not box:
        raise HTTPException(503, "当前环境尚未启用接口申请")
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
        return pilot.channel, pilot.area_codes, pilot.allow_http_for_local_demo
    for channel, policy in (settings.charging_interface_endpoints or {}).items():
        if policy.base_url.rstrip("/") == address:
            return channel, policy.area_codes, False
    return None


def candidate(row: ChargingInterface) -> ChargingIntegration | None:
    box = crypto_box()
    if not box:
        return None
    try:
        payload = json.loads(box.decrypt(row.sealed_config.encode()))
        policy = endpoint_policy(payload["base_url"])
        if not policy:
            return None
        channel, areas, allow_http = policy
        if allow_http and not settings.is_loopback_demo():
            return None
        return ChargingIntegration(
            **payload,
            channel=channel,
            area_codes=areas,
            allow_http_for_local_demo=allow_http,
            local_operator_id=row.operator_id,
            client_operator_id=row.client_operator_id,
            upstream_operator_id=row.upstream_operator_id,
        )
    except (InvalidToken, ValidationError, ValueError, KeyError):
        return None


def policy_hash(config: ChargingIntegration) -> str:
    policy = [config.base_url, config.source, config.area_codes, config.allow_http_for_local_demo]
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
    if purpose in {"inventory", "orders"} and (not row or not row.approved_source):
        pilot = legacy_config(operator_id)
        return pilot if version is None and pilot and pilot.source == source else None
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
