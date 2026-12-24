"""Charging push enrollment, receiver, verification and operational records."""

from datetime import date, datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from starlette.concurrency import run_in_threadpool

from app.authorization import authorize_business_write, require
from app.charging_interfaces import crypto_box, sync_config
from app.charging_push import CALLBACK_PATH, MAX_REQUEST_BYTES, Envelope, receive
from app.charging_push_data import PushMethod
from app.charging_push_logs import ReceiptLogView, read_log
from app.charging_revisions import ConfigEvent, config_events
from app.config import settings
from app.customer_charging import BEIJING, ChargingSyncError
from app.dependencies import DB, Actor, SnapshotActor
from app.models import (
    Audit,
    ChargingInterface,
    ChargingPushChange,
    ChargingPushChannel,
    ChargingPushLog,
    ChargingPushReceipt,
    ChargingPushVerification,
    Operator,
    Station,
    now,
)
from app.operational_contracts import SyncAccepted
from app.reporting import SnapshotDB
from app.routers.charging_interfaces import own_company, regulator
from app.scopes import require_global
from app.sync_schedule import order_scope

router = APIRouter(tags=["charging-push"])
BASE = "/api/v1/charging-push"
ChannelState = Literal["pending", "testing", "active", "paused", "rejected"]
ReceiptState = Literal["queued", "verified", "applied", "rejected", "failed"]


class WireResponse(BaseModel):
    Ret: int
    Msg: str
    Data: str
    Sig: str


wire_body = {
    "requestBody": {
        "required": True,
        "content": {
            "application/json": {"schema": Envelope.model_json_schema()},
        },
    }
}


@router.post(CALLBACK_PATH + "/query_token", response_model=WireResponse, openapi_extra=wire_body)
async def issue_token(request: Request, db: DB):
    return await receive_callback("query_token", request, db)


@router.post(CALLBACK_PATH + "/{method}", response_model=WireResponse, openapi_extra=wire_body)
async def callback(method: PushMethod, request: Request, db: DB):
    return await receive_callback(method, request, db)


async def receive_callback(method, request, db):
    if request.url.scheme != "https" and not settings.is_loopback_demo():
        raise HTTPException(403, "推送接收要求 HTTPS")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_REQUEST_BYTES:
            raise HTTPException(413, "推送报文超出大小限制")
        body.extend(chunk)
    try:
        envelope = Envelope.model_validate_json(body)
    except ValidationError:
        raise HTTPException(422, "推送报文格式错误") from None
    return await run_in_threadpool(
        receive, db, method, envelope, request.headers.get("Authorization")
    )


class PushApplication(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    version: int = Field(ge=0)
    sender_id: str = Field(pattern=r"^[A-Z0-9]{9}$")
    upstream_operator_id: str = Field(pattern=r"^[A-Z0-9]{9}$")
    methods: list[PushMethod] = Field(min_length=1, max_length=4)
    contact_name: str = Field(min_length=1, max_length=80)
    contact_phone: str = Field(min_length=5, max_length=80)


class PushAction(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    version: int = Field(ge=1)
    action: Literal[
        "open_test",
        "activate",
        "pause",
        "resume",
        "reject",
        "approve_change",
        "reject_change",
        "test_change",
    ]
    source: str | None = Field(default=None, max_length=50)
    districts: list[str] = Field(default_factory=list, max_length=50)
    note: str = Field(default="", max_length=300)


class PushChange(PushApplication):
    status: Literal["pending", "testing", "rejected"]
    note: str | None
    verified_methods: list[PushMethod]
    needs_test: bool


class PushChannel(BaseModel):
    change: PushChange | None = None
    operator_id: int
    operator_name: str
    sender_id: str
    upstream_operator_id: str
    methods: list[PushMethod]
    status: ChannelState
    version: int
    contact_name: str
    contact_phone: str
    source: str | None
    districts: list[str]
    note: str | None
    test_credentials_ready: bool
    active_credentials_ready: bool
    credentials_changed_at: datetime | None
    activated_at: datetime | None
    callback_path: str
    verified_methods: list[PushMethod]
    last_received_at: datetime | None
    last_failed_at: datetime | None
    today_received: int
    today_failed: int


class OwnPush(BaseModel):
    events: list[ConfigEvent] = Field(default_factory=list)
    operator_name: str
    submission_enabled: bool
    channel: PushChannel | None


class PushChannels(BaseModel):
    items: list[PushChannel]


class PushSource(BaseModel):
    source: str
    districts: list[str]


class PushChannelDetail(BaseModel):
    channel: PushChannel
    sources: list[PushSource]
    can_backfill: bool


class BackfillRequest(BaseModel):
    day: date
    request_key: str = Field(min_length=8, max_length=100)


class ReceiptSummary(BaseModel):
    id: int
    operator_id: int
    operator_name: str
    method: PushMethod
    source: str
    status: ReceiptState
    is_test: bool
    attempts: int
    received_at: datetime
    source_at: datetime
    processed_at: datetime | None
    error: str | None
    accepted: bool | None
    changed: int | None
    references: list[str]
    retryable: bool


class ReceiptPage(BaseModel):
    items: list[ReceiptSummary]
    total: int
    page: int
    page_size: int
    today_received: int
    today_failed: int
    pending: int


def midnight():
    return now().astimezone(BEIJING).replace(hour=0, minute=0, second=0, microsecond=0)


def test_methods(row, version=None):
    proof = ChargingPushVerification
    return select(proof.method).where(
        proof.operator_id == row.operator_id,
        proof.source == row.source,
        proof.config_version == (row.version if version is None else version),
    )


def change_view(db, row):
    change = db.get(ChargingPushChange, row.operator_id)
    if not change:
        return None
    verified = []
    if change.status == "testing":
        verified = sorted(db.scalars(test_methods(row, change.version)))
    return PushChange(
        **PushApplication.model_validate(change, from_attributes=True).model_dump(),
        note=change.note,
        status=change.status,
        verified_methods=verified,
        needs_test=row.status == "active" and not set(change.methods) <= set(row.methods),
    )


def project(db, row, operator_name):
    records = ChargingPushReceipt
    recent, failed, today, errors = db.execute(
        select(
            func.max(records.received_at).filter(records.status.in_(["applied", "verified"])),
            func.max(records.received_at).filter(records.status.in_(["failed", "rejected"])),
            func.count().filter(records.received_at >= midnight()),
            func.count().filter(
                records.received_at >= midnight(), records.status.in_(["failed", "rejected"])
            ),
        ).where(
            records.operator_id == row.operator_id, records.is_test.is_(row.status == "testing")
        )
    ).one()
    return PushChannel(
        change=change_view(db, row),
        operator_id=row.operator_id,
        operator_name=operator_name,
        sender_id=row.sender_id,
        upstream_operator_id=row.upstream_operator_id,
        methods=row.methods,
        status=row.status,
        version=row.version,
        contact_name=row.contact_name,
        contact_phone=row.contact_phone,
        source=row.source,
        districts=row.districts,
        note=row.note,
        test_credentials_ready=bool(row.test_credentials),
        active_credentials_ready=bool(row.active_credentials),
        credentials_changed_at=row.credentials_changed_at,
        activated_at=row.activated_at,
        callback_path=CALLBACK_PATH,
        # Only verified scopes can become active. Never mix a rejected trial into this list.
        verified_methods=sorted(row.methods)
        if row.status in {"active", "paused"}
        else sorted(db.scalars(test_methods(row)).all()),
        last_received_at=recent,
        last_failed_at=failed,
        today_received=today,
        today_failed=errors,
    )


def describe_sources(db, operator_id):
    rows = db.execute(
        select(Station.source, Station.district)
        .distinct()
        .where(
            Station.operator_id == operator_id,
        )
        .order_by(Station.source, Station.district)
    )
    grouped = {}
    for source, district in rows:
        grouped.setdefault(source, []).append(district)
    return [PushSource(source=source, districts=districts) for source, districts in grouped.items()]


def audit(db, user, operator_id, action, version, **detail):
    db.add(
        Audit(
            user_id=user.id,
            action=f"charging_push.{action}",
            object_id=operator_id,
            detail={"version": version, **detail},
        )
    )


@router.get(BASE + "/me", response_model=OwnPush)
def own(user: SnapshotActor, db: SnapshotDB):
    require(db, user, "applications.read")
    require_global(user)
    operator = own_company(db, user)
    row = db.get(ChargingPushChannel, operator.id)
    return OwnPush(
        events=config_events(db, operator.id, "charging_push"),
        operator_name=operator.name,
        submission_enabled=crypto_box() is not None and operator.enabled,
        channel=project(db, row, operator.name) if row else None,
    )


@router.post(BASE + "/me", response_model=PushChannel)
def submit(body: PushApplication, user: Actor, request: Request, db: DB):
    authorize_business_write(db, user, request, "applications.submit")
    require_global(user)
    if not crypto_box():
        raise HTTPException(503, "当前环境未开通推送接入")
    operator = own_company(db, user)
    db.refresh(operator, with_for_update=True)
    if not operator.enabled:
        raise HTTPException(409, "当前企业已停用")
    row = db.get(ChargingPushChannel, operator.id, with_for_update=True)
    change = db.get(ChargingPushChange, operator.id)
    latest = change or row
    if body.version != (latest.version if latest else 0) or (latest and latest.status == "pending"):
        raise HTTPException(409, "当前申请进度已更新，请刷新后操作")
    if row and row.status in {"testing", "active", "paused"}:
        if change and change.status != "rejected":
            raise HTTPException(409, "已有变更正在审核或联调")
        if body.sender_id != row.sender_id or body.upstream_operator_id != row.upstream_operator_id:
            raise HTTPException(409, "推送身份已绑定台账和凭据，变更编号须重新核验归属")
        if row.status == "paused" and not set(body.methods) <= set(row.methods):
            raise HTTPException(409, "暂停期间不能新增推送类型，请恢复渠道后联调")
        body.methods = list(dict.fromkeys(body.methods))
        fields = [
            name
            for name in ("contact_name", "contact_phone")
            if getattr(row, name) != getattr(body, name)
        ]
        if set(row.methods) != set(body.methods):
            fields.append("methods")
        if not fields:
            raise HTTPException(422, "请先修改配置")
        if not change:
            change = ChargingPushChange(operator_id=operator.id)
            db.add(change)
        for name, value in body.model_dump().items():
            setattr(change, name, value)
        change.status, change.version = "pending", body.version + 1
        change.submitted_at, change.note = now(), None
        audit(db, user, operator.id, "submit_change", change.version, fields=fields)
        db.flush()
        result = project(db, row, operator.name)
        db.commit()
        return result
    if not row:
        row = ChargingPushChannel(operator_id=operator.id, version=0)
        db.add(row)
    for name in ("sender_id", "upstream_operator_id", "contact_name", "contact_phone"):
        setattr(row, name, getattr(body, name))
    row.methods = list(dict.fromkeys(body.methods))
    row.status, row.version, row.submitted_at = "pending", row.version + 1, now()
    row.source, row.districts, row.note = None, [], None
    row.test_credentials = row.active_credentials = row.credentials_changed_at = None
    audit(db, user, operator.id, "submit", row.version)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "该推送方编号已存在，请与监管核对") from None
    return project(db, row, operator.name)


@router.get(BASE + "/channels", response_model=PushChannels)
def channels(user: SnapshotActor, db: SnapshotDB):
    regulator(user)
    require(db, user, "sync.read")
    rows = db.execute(
        select(ChargingPushChannel, Operator.name)
        .join(Operator)
        .order_by(
            (ChargingPushChannel.status == "pending").desc(),
            ChargingPushChannel.submitted_at.desc(),
        )
    )
    return PushChannels(items=[project(db, row, name) for row, name in rows])


@router.get(BASE + "/channels/{operator_id}", response_model=PushChannelDetail)
def channel_detail(operator_id: int, user: SnapshotActor, db: SnapshotDB):
    regulator(user)
    require(db, user, "sync.read")
    row = db.get(ChargingPushChannel, operator_id)
    if not row:
        raise HTTPException(404, "推送申请不存在")
    return PushChannelDetail(
        channel=project(db, row, db.get(Operator, operator_id).name),
        sources=describe_sources(db, operator_id),
        can_backfill=order_pull_config(db, row) is not None,
    )


def order_pull_config(db, row):
    if row.status != "active" or not row.source or "notification_orderInfo" not in row.methods:
        return None
    outbound = db.get(ChargingInterface, row.operator_id)
    version = outbound.version if outbound and outbound.approved_source else None
    config = sync_config(db, row.operator_id, row.source, "orders", version)
    if config and order_scope(db, config):
        return config, version
    return None


@router.post(
    BASE + "/channels/{operator_id}/order-backfill", status_code=202, response_model=SyncAccepted
)
def order_backfill(operator_id: int, body: BackfillRequest, user: Actor, request: Request, db: DB):
    from app.sync import enqueue_once

    authorize_business_write(db, user, request, "sync.write")
    regulator(user)
    if not date(1900, 1, 1) <= body.day < now().astimezone(BEIJING).date():
        raise HTTPException(422, "请选择已经结束的业务日")
    db.get(Operator, operator_id, with_for_update=True)
    channel = db.get(ChargingPushChannel, operator_id, with_for_update=True)
    binding = order_pull_config(db, channel) if channel else None
    if not binding:
        raise HTTPException(409, "请先启用同一数据来源的拉取和订单推送")
    config, version = binding
    try:
        task, created = enqueue_once(
            db,
            operator_id,
            body.request_key,
            source=config.source,
            purpose="orders",
            config_version=version,
            query_day=body.day,
            pull_trigger="regulator",
        )
    except ChargingSyncError as error:
        raise HTTPException(409, str(error)) from None
    if task.operator_id != operator_id or task.purpose != "orders" or task.query_day != body.day:
        raise HTTPException(409, "请求编号已用于其他同步条件")
    if created:
        audit(db, user, operator_id, "order_backfill", channel.version)
    db.commit()
    return SyncAccepted(id=task.id, status=task.status)


def review_change(db, user, operator, row, change, body):
    if not change or change.version != body.version or change.status not in {"pending", "testing"}:
        raise HTTPException(409, "配置变更进度已更新，请刷新后操作")
    if body.action == "reject_change":
        if not body.note:
            raise HTTPException(422, "请填写退回原因")
        change.status, change.note = "rejected", body.note
        change.version += 1
        version = change.version
    else:
        if not operator.enabled or not crypto_box():
            raise HTTPException(409, "企业已停用或推送接收未配置")
        view = change_view(db, row)
        if body.action == "test_change":
            if not view.needs_test or change.status != "pending" or not row.test_credentials:
                raise HTTPException(409, "请核对变更范围及联调凭据")
            change.status = "testing"
            change.version += 1
            version = change.version
        else:
            if view.needs_test and set(change.methods) != set(view.verified_methods):
                raise HTTPException(409, "请完成变更版本的全部推送联调")
            if db.scalar(
                select(ChargingPushReceipt.id)
                .where(
                    ChargingPushReceipt.operator_id == row.operator_id,
                    ChargingPushReceipt.status == "queued",
                )
                .limit(1)
            ):
                raise HTTPException(409, "请等待已接收的推送处理完毕后再切换配置")
            # A paused channel cannot gain untested methods through resume.
            if row.status == "paused" and not set(change.methods) <= set(row.methods):
                raise HTTPException(409, "暂停期间不能新增推送类型，请退回变更并恢复渠道后联调")
            row.methods = change.methods
            row.contact_name, row.contact_phone = change.contact_name, change.contact_phone
            row.submitted_at = change.submitted_at
            row.version = version = change.version + 1
            db.delete(change)
    audit(db, user, operator.id, body.action, version, note=body.note or None)
    db.flush()
    result = project(db, row, operator.name)
    db.commit()
    return result


@router.post(BASE + "/channels/{operator_id}/actions", response_model=PushChannel)
def review(operator_id: int, body: PushAction, user: Actor, request: Request, db: DB):
    authorize_business_write(db, user, request, "sync.write")
    regulator(user)
    require(db, user, "applications.review")
    operator = db.get(Operator, operator_id, with_for_update=True)
    row = db.get(ChargingPushChannel, operator_id, with_for_update=True)
    if not operator or not row:
        raise HTTPException(404, "推送申请不存在")
    change = db.get(ChargingPushChange, operator_id)
    if body.action in {"approve_change", "reject_change", "test_change"}:
        return review_change(db, user, operator, row, change, body)
    if change and change.status != "rejected" and body.action != "pause":
        raise HTTPException(409, "请先完成配置变更审核")
    allowed = {
        "open_test": {"pending", "testing"},
        "activate": {"testing"},
        "pause": {"active"},
        "resume": {"paused"},
        "reject": {"pending", "testing"},
    }
    if row.version != body.version or row.status not in allowed[body.action]:
        raise HTTPException(409, "当前申请进度已更新，请刷新后操作")
    if body.action in {"open_test", "activate", "resume"} and (
        not operator.enabled or not crypto_box()
    ):
        raise HTTPException(409, "企业已停用或推送接收未配置")
    if body.action == "open_test":
        available = {item.source: set(item.districts) for item in describe_sources(db, operator_id)}
        if not body.districts or not set(body.districts) <= available.get(body.source, set()):
            raise HTTPException(422, "请选择已绑定的台账来源和授权区域")
        if not row.test_credentials:
            raise HTTPException(409, "请先通过安全渠道配置联调凭据")
        row.source, row.districts = body.source, sorted(set(body.districts))
    if body.action == "activate":
        if not row.active_credentials or set(db.scalars(test_methods(row))) != set(row.methods):
            raise HTTPException(409, "请完成各类推送联调并配置正式凭据")
        row.activated_at = now()
    if body.action in {"pause", "reject"} and not body.note:
        raise HTTPException(422, "请填写处理原因")
    row.status = {
        "open_test": "testing",
        "activate": "active",
        "pause": "paused",
        "resume": "active",
        "reject": "rejected",
    }[body.action]
    if change:
        row.version = change.version
        db.delete(change)
    row.version += 1
    row.note = body.note or None
    audit(db, user, operator_id, body.action, row.version, note=row.note)
    db.commit()
    return project(db, row, operator.name)


def summary(receipt, name):
    result = receipt.result or {}
    return ReceiptSummary(
        id=receipt.id,
        operator_id=receipt.operator_id,
        operator_name=name,
        method=receipt.method,
        source=receipt.source,
        status=receipt.status,
        attempts=receipt.attempts,
        is_test=receipt.is_test,
        received_at=receipt.received_at,
        source_at=receipt.source_at,
        processed_at=receipt.processed_at,
        error=receipt.error,
        accepted=result.get("accepted"),
        changed=result.get("changed"),
        references=result.get("references", []),
        retryable=receipt.status == "failed" and receipt.payload is not None,
    )


def receipt_scope(db, user, *, include_body=False):
    require_global(user)
    if user.role == "operator":
        require(db, user, "applications.read")
        if include_body:
            require(db, user, "applications.submit")
        return [ChargingPushReceipt.operator_id == own_company(db, user).id]
    regulator(user)
    require(db, user, "sync.read")
    if include_body:
        require(db, user, "sync.write")
    return []


@router.get(BASE + "/receipts/{receipt_id}/log", response_model=ReceiptLogView)
def receipt_log(receipt_id: int, user: SnapshotActor, db: SnapshotDB):
    scope = receipt_scope(db, user, include_body=True)
    row = db.execute(
        select(ChargingPushReceipt, ChargingPushLog)
        .join(ChargingPushLog, ChargingPushLog.receipt_id == ChargingPushReceipt.id)
        .where(*scope, ChargingPushReceipt.id == receipt_id, ChargingPushLog.expires_at > now())
    ).one_or_none()
    if not row:
        raise HTTPException(404, "未留存报文或已超过保留期限")
    return read_log(db, *row)


@router.get(BASE + "/receipts", response_model=ReceiptPage)
def receipts(
    user: SnapshotActor,
    db: SnapshotDB,
    operator_id: int | None = None,
    method: PushMethod | None = None,
    status: ReceiptState | None = None,
    from_at: datetime | None = None,
    to_at: datetime | None = None,
    page: int = Query(1, ge=1, le=10000),
    page_size: int = Query(20, ge=1, le=100),
):
    record = ChargingPushReceipt
    scope = receipt_scope(db, user)
    if any(value is not None and value.utcoffset() is None for value in (from_at, to_at)):
        raise HTTPException(422, "时间筛选须包含时区")
    if from_at is not None and to_at is not None and from_at > to_at:
        raise HTTPException(422, "开始时间不得晚于结束时间")
    filters = list(scope)
    for field, value in (
        (record.operator_id, operator_id),
        (record.method, method),
        (record.status, status),
    ):
        if value is not None:
            filters.append(field == value)
    if from_at:
        filters.append(record.received_at >= from_at)
    if to_at:
        filters.append(record.received_at < to_at)
    daily_received, daily_failed, pending = db.execute(
        select(
            func.count().filter(record.received_at >= midnight()),
            func.count().filter(
                record.received_at >= midnight(), record.status.in_(["failed", "rejected"])
            ),
            func.count().filter(record.status == "queued"),
        ).where(*scope)
    ).one()
    rows = db.execute(
        select(record, Operator.name)
        .join(Operator, Operator.id == record.operator_id)
        .where(*filters)
        .order_by(record.received_at.desc(), record.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    return ReceiptPage(
        items=[summary(item, name) for item, name in rows],
        page=page,
        page_size=page_size,
        total=db.scalar(select(func.count()).select_from(record).where(*filters)),
        today_received=daily_received,
        today_failed=daily_failed,
        pending=pending,
    )


@router.post(BASE + "/receipts/{receipt_id}/retry", response_model=ReceiptSummary)
def retry(receipt_id: int, user: Actor, request: Request, db: DB):
    authorize_business_write(db, user, request, "sync.write")
    regulator(user)
    receipt = db.get(ChargingPushReceipt, receipt_id, with_for_update=True)
    if not receipt:
        raise HTTPException(404, "推送记录不存在")
    channel = db.get(ChargingPushChannel, receipt.operator_id, with_for_update=True)
    if (
        receipt.status != "failed"
        or not receipt.payload
        or receipt.source != channel.source
        or receipt.method not in channel.methods
        or channel.status != ("testing" if receipt.is_test else "active")
    ):
        raise HTTPException(409, "当前记录或渠道状态不允许重试")
    receipt.config_version = channel.version
    receipt.status, receipt.error, receipt.attempts = "queued", None, 0
    receipt.available_at, receipt.processed_at = now(), None
    audit(db, user, channel.operator_id, "retry", channel.version)
    db.commit()
    return summary(receipt, db.get(Operator, receipt.operator_id).name)
