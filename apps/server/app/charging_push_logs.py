"""Short-lived, encrypted diagnostics for authenticated business callbacks only."""

import base64
import json
import re
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Literal

from cryptography.fernet import InvalidToken
from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy import delete, select, update

from app.charging_interfaces import crypto_box
from app.db import SessionLocal
from app.models import ChargingPushLog, ChargingPushReceipt, now

LIVE_RETENTION = timedelta(days=7)
DIAGNOSTIC_RETENTION = timedelta(days=30)
RECEIPT_RETENTION = timedelta(days=180)
MASK = "****"
# Allow only protocol fields useful for matching inventory and diagnosing validation.
GROUPS = {
    "StationInfo",
    "ConnectorStatusInfo",
    "AlarmInfos",
    "OrderInfo",
    "EquipmentInfos",
    "ConnectorInfos",
}
IDENTIFIERS = {"OperatorID", "StationID", "ConnectorID", "EquipmentID", "ChannelID", "channelId"}
NUMBERS = {
    "Status",
    "StationStatus",
    "Time_stamp",
    "CurrentA",
    "VoltageA",
    "SOC",
    "Alert_code",
    "Elect",
    "ParkFree",
}
TIMES = {"Alert_time", "StartTime", "EndTime", "UpdateTime"}


class ReceiptLogView(BaseModel):
    request_json: str
    decoded_json: str | None
    response_json: str
    response_status: Literal[0, 1]
    expires_at: datetime


def masked_field(name, value, depth):
    if value is None:
        return None
    if name in GROUPS and depth < 5:
        if isinstance(value, dict):
            return masked_body(value, depth + 1)
        if isinstance(value, list):
            items = [
                masked_body(v, depth + 1) if isinstance(v, dict) else MASK for v in value[:100]
            ]
            return items if len(value) <= 100 else [*items, "…"]
    if (
        name in NUMBERS
        and isinstance(value, (int, str, Decimal))
        and re.fullmatch(r"-?[0-9]{1,24}(?:\.[0-9]{1,16})?", str(value))
    ):
        # Preserve JSON number types when lossless. Keep higher precision as a string.
        if isinstance(value, Decimal) and Decimal(str(float(value))) == value:
            return float(value)
        return str(value) if isinstance(value, Decimal) else value
    if isinstance(value, str):
        if name in IDENTIFIERS and re.fullmatch(r"[A-Za-z0-9_.:-]{1,100}", value):
            return value
        if name in TIMES and re.fullmatch(r"[0-9T :.+-]{1,32}", value):
            return value
        if name == "StartChargeSeq" and re.fullmatch(r"[A-Za-z0-9_.:-]{5,100}", value):
            return "**" + value[-4:]
    return MASK


def masked_body(body, depth=0):
    result = {}
    for name, value in body.items():
        if len(result) >= 100:
            result["…"] = MASK
            break
        if not re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]{0,63}", name):
            continue
        result[name] = masked_field(name, value, depth)
    return result


def log_identity(receipt):
    return [
        "charging-push-log",
        receipt.operator_id,
        receipt.id,
        receipt.method,
        receipt.fingerprint,
    ]


def save_log(db, box, receipt, envelope, body, response):
    request = envelope.model_dump()
    if body is None:
        # Never echo plaintext accidentally sent instead of a ciphertext.
        try:
            if len(base64.b64decode(request["Data"], validate=True)) % 16:
                request["Data"] = MASK
        except ValueError:
            request["Data"] = MASK
    snapshot = {
        "identity": log_identity(receipt),
        "request": request,
        "decoded": masked_body(body) if body is not None else None,
        "response": response,
        "response_status": 0 if receipt.result["accepted"] else 1,
    }
    sealed = box.encrypt(json.dumps(snapshot, separators=(",", ":")).encode())
    db.add(
        ChargingPushLog(
            receipt_id=receipt.id,
            sealed_log=sealed.decode(),
            # Shorten this only once a live callback has actually been applied.
            expires_at=receipt.received_at + DIAGNOSTIC_RETENTION,
        )
    )


def mark_applied(db, receipt):
    db.execute(
        update(ChargingPushLog)
        .where(ChargingPushLog.receipt_id == receipt.id)
        .values(expires_at=receipt.received_at + LIVE_RETENTION)
    )


def read_log(receipt, log):
    box = crypto_box()
    if not box:
        raise HTTPException(503, "推送报文保管密钥不可用")
    try:
        snapshot = json.loads(box.decrypt(log.sealed_log.encode()))
        if snapshot["identity"] != log_identity(receipt):
            raise InvalidToken
        return ReceiptLogView(
            request_json=json.dumps(snapshot["request"], indent=2),
            decoded_json=(
                json.dumps(snapshot["decoded"], ensure_ascii=False, indent=2)
                if snapshot["decoded"] is not None
                else None
            ),
            response_json=json.dumps(snapshot["response"], indent=2),
            response_status=snapshot["response_status"],
            expires_at=log.expires_at,
        )
    except (InvalidToken, ValueError, KeyError, TypeError):
        raise HTTPException(503, "推送报文校验失败，无法查看") from None


def purge_expired(batch_size=500):
    """Commit one bounded batch at a time without blocking an active worker."""
    cutoff = now()
    logs, receipts = ChargingPushLog, ChargingPushReceipt
    with SessionLocal.begin() as db:
        expired = (
            select(logs.receipt_id)
            .where(logs.expires_at <= cutoff)
            .order_by(logs.expires_at)
            .limit(batch_size)
            .with_for_update(skip_locked=True)
        )
        removed = db.execute(delete(logs).where(logs.receipt_id.in_(expired))).rowcount
        old = (
            select(receipts.id)
            .where(receipts.received_at <= cutoff - RECEIPT_RETENTION, receipts.status != "queued")
            .order_by(receipts.received_at)
            .limit(batch_size)
            .with_for_update(skip_locked=True)
        )
        purged = db.execute(delete(receipts).where(receipts.id.in_(old))).rowcount
        return max(removed, purged) == batch_size
