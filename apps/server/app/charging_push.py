"""Authenticate callbacks and persist receipts before replying to the caller."""

import hashlib
import hmac
import json
import logging
from datetime import datetime, timedelta

from cryptography.fernet import InvalidToken
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError, model_validator
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError

from app.charging_interfaces import crypto_box, sync_config
from app.charging_push_data import (
    PUSH_MODELS,
    PushDataError,
    UnboundStation,
    apply_message,
    business_refs,
    check_targets,
    normalize_station_notification,
    validation_message,
)
from app.charging_push_logs import mark_applied, save_log
from app.charging_wire import ChargingWire
from app.customer_charging import BEIJING, ChargingSyncError
from app.db import SessionLocal
from app.models import (
    ChargingInterface,
    ChargingPushChange,
    ChargingPushChannel,
    ChargingPushReceipt,
    ChargingPushVerification,
    Operator,
    Station,
    now,
)

CALLBACK_PATH = "/api/v1/charging-callbacks"
TOKEN_TTL = 3600
MAX_REQUEST_BYTES = 2 * 1024 * 1024
AUTH_ERROR = "推送认证失败，请核对身份、凭据、时钟和令牌"


class PushCredentials(BaseModel):
    model_config = ConfigDict(hide_input_in_errors=True, extra="forbid")

    operator_secret: SecretStr = Field(min_length=16, max_length=256)
    sig_secret: SecretStr = Field(min_length=16, max_length=256)
    data_secret: SecretStr
    data_iv: SecretStr

    @model_validator(mode="after")
    def valid(self):
        for key in (self.data_secret, self.data_iv):
            if len(key.get_secret_value().encode()) != 16:
                raise ValueError("AES 密钥和初始向量须各为 16 字节")
        return self

    def seal(self, box, operator_id, environment):
        return box.encrypt(
            json.dumps(
                {
                    "operator_id": operator_id,
                    "environment": environment,
                    "keys": {
                        name: getattr(self, name).get_secret_value()
                        for name in type(self).model_fields
                    },
                }
            ).encode()
        ).decode()

    def wire(self):
        return ChargingWire(
            *(
                key.get_secret_value().encode()
                for key in (self.sig_secret, self.data_secret, self.data_iv)
            )
        )


class Envelope(BaseModel):
    model_config = ConfigDict(hide_input_in_errors=True, extra="forbid")

    OperatorID: str = Field(pattern=r"^[A-Z0-9]{9}$")
    Data: str = Field(min_length=1, max_length=MAX_REQUEST_BYTES)
    TimeStamp: str = Field(pattern=r"^[0-9]{14}$")
    Seq: str = Field(pattern=r"^[0-9]{4}$")
    Sig: str = Field(pattern=r"^[0-9a-fA-F]{32}$")

    def signed_input(self):
        return self.OperatorID + self.Data + self.TimeStamp + self.Seq


class TokenRequest(BaseModel):
    OperatorID: str = Field(pattern=r"^[A-Z0-9]{9}$")
    OperatorSecret: SecretStr = Field(max_length=256)


def unseal(box, blob, operator_id, environment):
    try:
        data = json.loads(box.decrypt(blob.encode()))
        if data["operator_id"] == operator_id and data["environment"] == environment:
            return PushCredentials.model_validate(data["keys"])
    except (InvalidToken, ValidationError, ValueError, KeyError, TypeError, AttributeError):
        pass
    return None


def authenticated_channel(db, sender_id):
    channel = db.scalar(
        select(ChargingPushChannel)
        .join(Operator, Operator.id == ChargingPushChannel.operator_id)
        .where(
            ChargingPushChannel.sender_id == sender_id,
            ChargingPushChannel.status.in_(["testing", "active"]),
            Operator.enabled,
        )
        .with_for_update(of=ChargingPushChannel)
    )
    if not channel:
        # Correlate a sender mismatch during commissioning without logging the envelope.
        logging.getLogger(__name__).warning(
            "Unmatched charging sender fingerprint=%s",
            hashlib.sha256(sender_id.encode()).hexdigest()[:12],
        )
        raise HTTPException(401, AUTH_ERROR)
    return channel


def token_claims(channel):
    return {
        "purpose": "charging-callback",
        "operator": channel.operator_id,
        "version": channel.version,
    }


def verify_token(authorization, box, channel):
    if not authorization or len(authorization) > 4096 or not authorization.startswith("Bearer "):
        raise HTTPException(401, AUTH_ERROR)
    try:
        claims = json.loads(box.decrypt(authorization[7:].encode(), ttl=TOKEN_TTL))
    except (InvalidToken, ValueError):
        raise HTTPException(401, AUTH_ERROR) from None
    if claims != token_claims(channel):
        raise HTTPException(401, AUTH_ERROR)


def request_missing_inventory(db, channel, data):
    """Refresh only through an independently approved pull, never from a callback body."""
    from app.sync import enqueue_once

    if channel.status != "active" or not channel.source or channel.source == "demo":
        return None
    if any(item.OperatorID != channel.upstream_operator_id for item in data.StationInfo):
        return None
    pull = db.get(ChargingInterface, channel.operator_id)
    version = pull.version if pull and pull.approved_source else None
    config = sync_config(db, channel.operator_id, channel.source, "inventory", version)
    if not config or config.upstream_operator_id != channel.upstream_operator_id:
        return None
    if not set(config.area_codes.values()).issubset(channel.districts):
        return None
    ids = {item.StationID for item in data.StationInfo}
    existing = db.execute(
        select(Station.operator_id, Station.district).where(
            Station.source == channel.source, Station.external_id.in_(ids)
        )
    ).all()
    if any(owner != channel.operator_id or area not in channel.districts for owner, area in existing):
        return None
    if len(existing) == len(ids):
        return None
    # Coalesce bursts across stations and repeated deliveries for this source.
    key = f"push-inventory-{channel.operator_id}-{int(now().timestamp()) // 300}"
    try:
        task, _ = enqueue_once(
            db, channel.operator_id, key, source=channel.source, config_version=version,
            pull_trigger="callback",
        )
    except ChargingSyncError:
        return None
    if task.operator_id == channel.operator_id and task.purpose == "inventory":
        return task.id
    return None


def pending_test_channel(db, live):
    # A detached test view keeps the approved row and its live tokens untouched.
    change = db.get(ChargingPushChange, live.operator_id)
    if live.status != "active" or not change or change.status != "testing":
        return None
    return ChargingPushChannel(
        operator_id=live.operator_id,
        sender_id=live.sender_id,
        upstream_operator_id=live.upstream_operator_id,
        source=live.source,
        methods=change.methods,
        districts=live.districts,
        version=change.version,
        status="testing",
        test_credentials=live.test_credentials,
    )


def decode_notification(wire, method, data):
    return validate_notification(method, decrypt_notification(wire, data))


def decrypt_notification(wire, data):
    try:
        return wire.decrypt(data)
    except (UnicodeDecodeError, json.JSONDecodeError, TypeError, RecursionError):
        raise PushDataError("报文正文不是有效的 JSON 对象") from None
    except ValueError:
        raise PushDataError("报文解密失败，请核对密文和加密参数") from None


def validate_notification(method, body):
    if method == "notification_stationInfo":
        body = normalize_station_notification(body)
    try:
        return PUSH_MODELS[method].model_validate(body)
    except ValidationError as error:
        raise PushDataError(validation_message(error)) from None


def receive(db, method, envelope, authorization):
    box = crypto_box()
    if not box:
        raise HTTPException(503, "推送接收尚未配置")
    channel = authenticated_channel(db, envelope.OperatorID)
    is_test = channel.status == "testing"
    environment = "test" if is_test else "live"
    sealed = channel.test_credentials if is_test else channel.active_credentials
    credentials = unseal(box, sealed, channel.operator_id, environment)
    signed = envelope.signed_input()
    try:
        submitted = datetime.strptime(envelope.TimeStamp, "%Y%m%d%H%M%S").replace(tzinfo=BEIJING)
    except ValueError:
        raise HTTPException(401, AUTH_ERROR) from None
    if not credentials or abs(now() - submitted) > timedelta(minutes=5):
        raise HTTPException(401, AUTH_ERROR)
    wire = credentials.wire()
    if not wire.matches(signed, envelope.Sig):
        trial = pending_test_channel(db, channel)
        credentials = (
            unseal(box, trial.test_credentials, trial.operator_id, "test") if trial else None
        )
        if not credentials or not credentials.wire().matches(signed, envelope.Sig):
            raise HTTPException(401, AUTH_ERROR)
        channel, wire, is_test = trial, credentials.wire(), True
    if method == "query_token":
        try:
            login = TokenRequest.model_validate(wire.decrypt(envelope.Data))
        except (ValueError, TypeError):
            raise HTTPException(401, AUTH_ERROR) from None
        if login.OperatorID != envelope.OperatorID or not hmac.compare_digest(
            login.OperatorSecret.get_secret_value().encode(),
            credentials.operator_secret.get_secret_value().encode(),
        ):
            raise HTTPException(401, AUTH_ERROR)
        token = box.encrypt(json.dumps(token_claims(channel)).encode()).decode()
        return wire.response(
            {
                "OperatorID": channel.sender_id,
                "SuccStat": 0,
                "FailReason": 0,
                "AccessToken": token,
                "TokenAvailableTime": TOKEN_TTL,
            }
        )
    verify_token(authorization, box, channel)
    if method not in channel.methods or not channel.source:
        raise HTTPException(403, "该渠道未获授权推送此类数据")
    fingerprint = hashlib.sha256(signed.encode()).hexdigest()
    existing = db.scalar(
        select(ChargingPushReceipt).where(
            ChargingPushReceipt.operator_id == channel.operator_id,
            ChargingPushReceipt.fingerprint == fingerprint,
        )
    )
    if existing:
        if existing.method != method or existing.is_test != is_test:
            raise HTTPException(409, "报文与原接收记录不一致")
        return wire.response(
            {"Status": 1 if (existing.result or {}).get("accepted") is False else 0}
        )
    body, payload, rejection, references = None, None, None, []
    try:
        body = decrypt_notification(wire, envelope.Data)
        candidate = validate_notification(method, body)
        references = business_refs(candidate)
        check_targets(db, channel, candidate)
        payload = candidate.model_dump(mode="json")
    except UnboundStation as error:
        task_id = request_missing_inventory(db, channel, candidate)
        rejection = (
            f"场站未绑定，已请求台账同步 SYNC-{task_id}，请在绑定后重新推送"
            if task_id else str(error)
        )
    except PushDataError as error:
        rejection = str(error)
    accepted = rejection is None
    response = wire.response({"Status": 0 if accepted else 1})
    receipt = ChargingPushReceipt(
        operator_id=channel.operator_id,
        config_version=channel.version,
        method=method,
        fingerprint=fingerprint,
        source=channel.source,
        is_test=is_test,
        status="queued" if accepted else "rejected",
        source_at=submitted,
        payload=payload,
        error=rejection,
        result={"accepted": accepted, "references": references},
        processed_at=None if accepted else now(),
    )
    db.add(receipt)
    db.flush()
    save_log(db, box, receipt, envelope, body, response)
    db.commit()
    return response


def process_one():
    with SessionLocal.begin() as db:
        receipt = db.scalar(
            select(ChargingPushReceipt)
            .where(
                ChargingPushReceipt.status == "queued", ChargingPushReceipt.available_at <= now()
            )
            .order_by(ChargingPushReceipt.id)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if not receipt:
            return False
        operator = db.get(Operator, receipt.operator_id, with_for_update=True)
        channel = db.get(ChargingPushChannel, receipt.operator_id, with_for_update=True)
        if receipt.is_test and channel.status == "active":
            channel = pending_test_channel(db, channel) or channel
        receipt.attempts += 1
        receipt.processed_at = now()
        receipt.error = None
        try:
            with db.begin_nested():
                if (
                    channel.status != ("testing" if receipt.is_test else "active")
                    or not operator.enabled
                    or channel.source != receipt.source
                    or receipt.config_version != channel.version
                    or receipt.method not in channel.methods
                ):
                    raise PushDataError("渠道已停用或授权已变更，请核对后重试")
                data = PUSH_MODELS[receipt.method].model_validate(receipt.payload)
                check_targets(db, channel, data)
                changed = (
                    0 if receipt.is_test else apply_message(db, channel, data, receipt.source_at)
                )
                if receipt.is_test:
                    scope = {"source": receipt.source, "config_version": receipt.config_version}
                    db.execute(
                        insert(ChargingPushVerification)
                        .values(operator_id=receipt.operator_id, method=receipt.method, **scope)
                        .on_conflict_do_update(index_elements=["operator_id", "method"], set_=scope)
                    )
                else:
                    mark_applied(db, receipt)
                db.flush()
            receipt.status = "verified" if receipt.is_test else "applied"
            receipt.result = {**(receipt.result or {}), "accepted": True, "changed": changed}
            receipt.payload = None
        except PushDataError as error:
            receipt.status, receipt.error = "failed", str(error)
        except (ValidationError, TypeError, ValueError):
            receipt.status, receipt.error = "failed", "数据与已入库记录冲突或不符合台账约束"
        except SQLAlchemyError:
            receipt.status = "queued" if receipt.attempts < 3 else "failed"
            receipt.available_at = now() + timedelta(seconds=30 * receipt.attempts)
            receipt.error = "入库暂时失败，请核对处理记录"
        return True
