"""Short-lived, encrypted diagnostics for authenticated business callbacks only."""

import base64
import hashlib
import json
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Literal

import simplejson
from cryptography.fernet import InvalidToken
from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy import delete, select, update

from app.charging_interfaces import crypto_box
from app.db import SessionLocal
from app.models import ChargingPushChannel, ChargingPushLog, ChargingPushReceipt, now

LIVE_RETENTION = timedelta(days=7)
DIAGNOSTIC_RETENTION = timedelta(days=30)
RECEIPT_RETENTION = timedelta(days=180)
MASK = "****"


class ReceiptLogView(BaseModel):
    request_json: str
    decoded_json: str | None
    decoded_complete: bool
    response_json: str
    response_status: Literal[0, 1]
    expires_at: datetime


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
        "version": 2,
        "decoded": body,
        "response": response,
        "response_status": 0 if receipt.result["accepted"] else 1,
    }
    # Keep JSON decimals as numbers without rounding them through a float.
    sealed = box.encrypt(simplejson.dumps(snapshot, separators=(",", ":"), allow_nan=True).encode())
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


def recover_legacy_body(db, box, receipt, snapshot):
    """Older logs have a redacted copy. Only decrypt with the original channel and environment."""
    from app.charging_push import Envelope, unseal

    channel = db.get(ChargingPushChannel, receipt.operator_id)
    if channel is None:
        return None
    try:
        envelope = Envelope.model_validate(snapshot["request"])
        signed = envelope.signed_input()
        if (
            envelope.OperatorID != channel.sender_id
            or hashlib.sha256(signed.encode()).hexdigest() != receipt.fingerprint
        ):
            return None
        keys = unseal(
            box,
            channel.test_credentials if receipt.is_test else channel.active_credentials,
            receipt.operator_id,
            "test" if receipt.is_test else "live",
        )
        if keys is None:
            return None
        wire = keys.wire()
        if not wire.matches(signed, envelope.Sig):
            return None
        # The data key or IV can rotate independently of the signing key.
        if wire.decrypt(snapshot["response"]["Data"]) != {"Status": snapshot["response_status"]}:
            return None
        return wire.decrypt(envelope.Data)
    except (ValueError, TypeError, KeyError, RecursionError):
        return None


def read_log(db, receipt, log):
    box = crypto_box()
    if not box:
        raise HTTPException(503, "推送报文保管密钥不可用")
    try:
        snapshot = json.loads(box.decrypt(log.sealed_log.encode()), parse_float=Decimal)
        if snapshot["identity"] != log_identity(receipt):
            raise InvalidToken
        decoded = snapshot["decoded"]
        complete = decoded is not None and snapshot.get("version") == 2
        if decoded is not None and "version" not in snapshot:
            recovered = recover_legacy_body(db, box, receipt, snapshot)
            if recovered is not None:
                decoded, complete = recovered, True
        return ReceiptLogView(
            request_json=json.dumps(snapshot["request"], indent=2),
            decoded_json=(
                simplejson.dumps(decoded, ensure_ascii=False, indent=2, allow_nan=True)
                if decoded is not None
                else None
            ),
            decoded_complete=complete,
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
