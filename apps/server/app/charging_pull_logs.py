"""Encrypted, attempt-scoped diagnostics for the station pull worker."""

import json
import logging
import re
import tempfile
import time
from datetime import datetime
from decimal import Decimal

import simplejson
from cryptography.fernet import InvalidToken
from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy import delete, insert, select, update

from app.charging_interfaces import crypto_box
from app.charging_push_logs import DIAGNOSTIC_RETENTION, LIVE_RETENTION, MASK, RECEIPT_RETENTION
from app.customer_charging import ChargingSyncError
from app.db import SessionLocal
from app.models import ChargingPullLog, now

logger = logging.getLogger(__name__)
PRIVATE_FIELD = re.compile(
    r"secret|token(?!availabletime$)|authorization|password|dataiv|apikey|cookie|privatekey|sigkey|datakey",
    re.IGNORECASE,
)


def redact(value, secrets):
    if isinstance(value, dict):
        return {
            key: MASK
            if PRIVATE_FIELD.search(re.sub(r"[^a-zA-Z]", "", key))
            else redact(child, secrets)
            for key, child in value.items()
        }
    if isinstance(value, list):
        return [redact(v, secrets) for v in value]
    if isinstance(value, str) and any(isinstance(s, str) and s and s in value for s in secrets):
        return MASK
    return value


def identity(task, attempt, sequence, method):
    return ["station-pull", task.operator_id, task.id, task.source, attempt, sequence, method]


def dump(value, indent=None):
    return simplejson.dumps(value, ensure_ascii=False, indent=indent, default=str, allow_nan=False)


class PullTrace:
    """Hold at most one plaintext exchange. Spill only encrypted data between pages."""

    def __init__(self, task):
        self.task = task
        self.attempt = task.attempts
        self.box = crypto_box()
        self.rows = []
        self.changes = {}
        self.current = None
        self.spool = None

    def begin(self, config, endpoint, envelope, payload, token):
        self.finish()
        self.config = config
        self.secrets = (
            token,
            *(
                s.get_secret_value()
                for s in (
                    config.operator_secret,
                    config.sig_secret,
                    config.data_secret,
                    config.data_iv,
                )
            ),
        )
        self.started = time.monotonic()
        self.current = {
            "method": endpoint,
            "sequence": len(self.rows) + 1,
            "requested_at": now(),
            "page": payload.get("PageNo"),
            "http_status": None,
            "error": None,
        }
        self.request = envelope
        self.params = payload
        self.reply = self.decoded = None
        self.parsed = []
        self.elapsed = None

    def response(self, status):
        self.current["http_status"] = status

    def parsed_row(self, index, record=None, reason=None):
        self.parsed.append(
            {"序号": index, "结果": reason or "解析成功", **({"数据": record} if record else {})}
        )

    def snapshot(self):
        config = self.config
        method = self.current["method"]
        auth = method == "query_token"
        request = dict(self.request)
        if auth:
            # Even ciphertext from the token exchange can be replayed. Never retain it.
            request.update(Data=MASK, Sig=MASK)
        decoded = self.decoded
        hidden = auth or decoded is None
        if decoded is not None:
            fields = {"SuccStat", "FailReason"}
            if auth:
                fields.update(("OperatorID", "AccessToken", "TokenAvailableTime"))
            else:
                fields.update(("FailReasonMsg", "PageNo", "PageCount", "ItemSize"))
            decoded = {
                k: v for k, v in decoded.items() if k in fields and isinstance(v, (str, int))
            }
        if decoded is not None and not auth:
            stations = self.decoded.get("StationInfos")
            safe = []
            for station in stations if isinstance(stations, list) else []:
                if (
                    isinstance(station, dict)
                    and station.get("OperatorID") == config.upstream_operator_id
                    and station.get("CountryCode") == "CN"
                    and isinstance(station.get("AreaCode"), str)
                    and station["AreaCode"] in config.area_codes
                ):
                    safe.append(station)
                else:
                    hidden = True
                    safe.append({"提示": "归属不明或超出授权范围，已隐藏"})
            if isinstance(stations, list):
                decoded["StationInfos"] = safe
            sanitized = redact(decoded, self.secrets)
            # If any content is withheld, its original ciphertext must be withheld too.
            hidden = hidden or sanitized != self.decoded
            decoded = sanitized
        elif decoded is not None:
            decoded = redact(decoded, (*self.secrets, decoded.get("AccessToken")))
        reply = None
        if isinstance(self.reply, dict):
            reply = {}
            if type(self.reply.get("Ret")) is int:
                reply["Ret"] = self.reply["Ret"]
            message = self.reply.get("Msg")
            if isinstance(message, str):
                reply["Msg"] = MASK if auth and message else redact(message, self.secrets)
            for key in ("Data", "Sig"):
                if key in self.reply:
                    reply[key] = MASK if hidden else self.reply[key]
        result = {
            "identity": identity(self.task, self.attempt, self.current["sequence"], method),
            "url": config.base_url.rstrip("/") + "/" + method,
            "request": request,
            "params": redact(self.params, self.secrets),
            "response": reply or None,
            "decoded": decoded,
            "parsed": redact(self.parsed, self.secrets),
            "masked": hidden,
        }
        return result

    def finish(self, failure=None):
        if not self.current:
            return
        row = self.current
        row["duration_ms"] = (
            self.elapsed
            if self.elapsed is not None
            else int((time.monotonic() - self.started) * 1000)
        )
        if failure is not None:
            row["error"] = (
                str(failure) if isinstance(failure, ChargingSyncError) else "请求或解析未完成"
            )
        try:
            if self.box:
                snapshot = self.snapshot()
                if self.spool is None:
                    self.spool = tempfile.SpooledTemporaryFile(max_size=2 * 1024 * 1024)  # noqa: SIM115 - closed in execute finally
                encrypted = self.box.encrypt(dump(snapshot).encode())
                row["offset"] = self.spool.tell()
                self.spool.write(encrypted)
                row["size"] = len(encrypted)
        except Exception:  # noqa: BLE001 - a diagnostic must never break a pull or log the payload
            logger.warning("Could not seal station diagnostics for task %s", self.task.id)
        finally:
            self.rows.append(row)
            self.current = self.params = self.request = self.reply = None
            self.decoded = self.parsed = self.secrets = None

    def store(self, db, task):
        """Commit evidence only with the winning lease, including a failed attempt."""
        if not self.rows or self.attempt != task.attempts:
            return
        succeeded = task.status == "succeeded"
        try:
            with db.begin_nested():
                for meta in self.rows:
                    row = meta.copy()
                    offset = row.pop("offset", None)
                    length = row.pop("size", None)
                    sealed = None
                    if length:
                        self.spool.seek(offset)
                        sealed = self.spool.read(length)
                        if succeeded and self.changes and row["method"] == "query_stations_info":
                            snap = json.loads(self.box.decrypt(sealed), parse_float=Decimal)
                            for item in snap["parsed"]:
                                if "数据" in item:
                                    data = item.pop("数据")
                                    item["入库"] = self.changes.get(data["external_id"], "未入库")
                                    item["数据"] = data
                            sealed = self.box.encrypt(dump(snap).encode())
                    ttl = LIVE_RETENTION if succeeded and not row["error"] else DIAGNOSTIC_RETENTION
                    db.execute(
                        insert(ChargingPullLog).values(
                            **row,
                            task_id=task.id,
                            attempt=self.attempt,
                            sealed_log=sealed.decode() if sealed else None,
                            expires_at=row["requested_at"] + ttl,
                        )
                    )
        except Exception:  # noqa: BLE001
            logger.warning("Could not save station diagnostics for task %s", task.id)

    def close(self):
        if self.spool is not None:
            self.spool.close()


class PullLogView(BaseModel):
    url: str
    request_json: str
    params_json: str
    response_json: str | None
    decoded_json: str | None
    parsed_json: str | None
    masked: bool
    expires_at: datetime


def read_log(task, row):
    box = crypto_box()
    if not box:
        raise HTTPException(503, "拉取报文保管密钥不可用")
    try:
        snap = json.loads(box.decrypt(row.sealed_log.encode()), parse_float=Decimal)
        if snap["identity"] != identity(task, row.attempt, row.sequence, row.method):
            raise InvalidToken
        return PullLogView(
            url=snap["url"],
            request_json=dump(snap["request"], 2),
            params_json=dump(snap["params"], 2),
            response_json=dump(snap["response"], 2) if snap["response"] is not None else None,
            decoded_json=dump(snap["decoded"], 2) if snap["decoded"] is not None else None,
            parsed_json=dump(snap["parsed"], 2)
            if snap["parsed"] or (snap["decoded"] or {}).get("StationInfos") == []
            else None,
            masked=snap["masked"],
            expires_at=row.expires_at,
        )
    except (InvalidToken, ValueError, TypeError, KeyError):
        raise HTTPException(503, "拉取报文校验失败，无法查看") from None


def purge_expired_pulls(batch_size=500):
    # Keep timing and response summaries intact when individual bodies expire.
    cutoff = now()
    logs = ChargingPullLog
    with SessionLocal.begin() as db:
        expired = (
            select(logs.id)
            .where(logs.expires_at <= cutoff, logs.sealed_log.is_not(None))
            .order_by(logs.expires_at)
            .limit(batch_size)
            .with_for_update(skip_locked=True)
        )
        cleared = db.execute(
            update(logs).where(logs.id.in_(expired)).values(sealed_log=None)
        ).rowcount
        old = (
            select(logs.id)
            .where(logs.requested_at <= cutoff - RECEIPT_RETENTION)
            .order_by(logs.requested_at)
            .limit(batch_size)
            .with_for_update(skip_locked=True)
        )
        removed = db.execute(delete(logs).where(logs.id.in_(old))).rowcount
        return max(cleared, removed) == batch_size
