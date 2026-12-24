from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field, StrictBool
from sqlalchemy import select

from app.authorization import authorize_business_write, require
from app.charging_interfaces import (
    candidate,
    destination_issue,
    own_inventory_binding,
    service_origin,
    sync_config,
)
from app.config import settings
from app.contracts import OperatorList
from app.customer_charging import ChargingSyncError
from app.dependencies import DB, Actor, SnapshotActor
from app.models import Audit, ChargingInterface, ChargingPullHistory, Operator, SyncTask, now
from app.operational_contracts import SyncAccepted, SyncTaskItem, SyncTaskList
from app.order_reconciliation import OrderReconciliation
from app.reporting import SnapshotDB
from app.scopes import require_global
from app.sync_schedule import (
    ScheduleInput,
    SyncQuality,
    order_scope,
    quality,
    set_schedule,
    source_config,
)

router = APIRouter()


class SyncRequest(BaseModel):
    request_key: str = Field(min_length=8, max_length=100)
    force_full: StrictBool = False


class SyncInput(SyncRequest):
    purpose: Literal["inventory", "status"] = "inventory"
    operator_id: int
    source: str = Field(default="demo", min_length=1, max_length=50)


class CustomerInterfaceConfig(BaseModel):
    operator_name: str
    client_operator_id: str
    upstream_operator_id: str
    service_origin: str
    authorized_districts: list[str]


class SyncOperatorChoices(OperatorList):
    demo_enabled: bool
    customer_source: str | None
    customer_operator_id: int | None
    customer_interface: CustomerInterfaceConfig | None = None
    customer_sources: dict[str, int]
    demo_excluded_operator_ids: list[int]


class OwnStationSync(BaseModel):
    available: bool
    verifying: bool = False
    task: SyncTaskItem | None = None
    unavailable_reason: str | None = None


def task_item(task: SyncTask) -> SyncTaskItem:
    return SyncTaskItem(
        id=task.id,
        request_key=task.request_key,
        source=task.source,
        status=task.status,
        operator_id=task.operator_id,
        purpose=task.purpose,
        trigger=task.pull_trigger,
        difference_count=task.reconciliation["difference_count"] if task.reconciliation else None,
        query_day=task.query_day.isoformat() if task.query_day else None,
        attempts=task.attempts,
        error=task.error,
        result=task.result,
        pull_mode=task.pull_mode,
        query_since=task.query_since,
        ledger_stations=task.ledger_stations,
        created_at=task.created_at.isoformat(),
        completed_at=task.completed_at.isoformat() if task.completed_at else None,
    )


def enqueue_task(db, user, operator_id, source, body: SyncRequest, config_version):
    from app.sync import enqueue_once

    purpose = body.purpose if isinstance(body, SyncInput) else "inventory"

    try:
        task, created = enqueue_once(
            db,
            operator_id,
            body.request_key,
            source=source,
            config_version=config_version,
            force_full=body.force_full,
            purpose=purpose,
            pull_trigger=user.role if source != "demo" else None,
        )
    except ChargingSyncError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "请求标识冲突") from exc
    if task.operator_id != operator_id or task.purpose != purpose:
        raise HTTPException(409, "请求标识已用于其他同步任务")
    if created:
        db.add(
            Audit(
                user_id=user.id,
                action="sync.enqueue",
                object_id=task.id,
                detail={"source": source, "force_full": body.force_full, "purpose": purpose},
            )
        )
    return task


def own_operator_id(db, user) -> int:
    if user.role != "operator" or user.operator_id is None:
        raise HTTPException(403, "仅运营商可同步本企业台账")
    require_global(user)
    require(db, user, "stations.read")
    return user.operator_id


def pull_unavailable_reason(db, operator_id: int) -> str:
    """Explain a missing binding without exposing credentials or another operator's settings."""
    row = db.get(ChargingInterface, operator_id)
    if not row:
        if db.get(ChargingPullHistory, operator_id):
            return (
                "台账已迁入，主动拉取尚未启用。请在「接口配置 → 主动拉取」"
                "补齐完整接口地址、四项凭据和对接人信息，保存后自动校验。"
            )
        return "主动拉取尚未启用。请在「接口配置 → 主动拉取」填写接入资料，保存后自动校验。"
    if row.status == "paused":
        return "主动拉取已暂停。请在「接口配置」查看暂停原因。"
    if row.status == "rejected":
        return "旧配置已退回，请在「接口配置」核对资料后保存并校验。"
    if row.status == "failed":
        reason = (row.note or "请核对配置").rstrip("。")
        return f"拉取校验失败。{reason}。请在「接口配置」修改或重新校验。"
    if row.status == "pending":
        if not candidate(row):
            return destination_issue(row)
        return "主动拉取正在自动校验，通过后将自动启用并同步电站。"
    if row.status == "approved" and not candidate(row):
        return f"主动拉取配置不可用。{destination_issue(row)}"
    return "主动拉取配置不可用。请联系平台管理员核对拉取地址、凭据和授权区域。"


@router.get("/api/v1/sync/tasks/me", response_model=OwnStationSync)
def own_station_sync(user: SnapshotActor, db: SnapshotDB):
    operator_id = own_operator_id(db, user)
    binding = own_inventory_binding(db, operator_id)
    if binding is None:
        row = db.get(ChargingInterface, operator_id)
        return OwnStationSync(
            available=False,
            verifying=bool(row and row.status == "pending" and candidate(row)),
            unavailable_reason=pull_unavailable_reason(db, operator_id),
        )
    source, _ = binding
    task = db.scalar(
        select(SyncTask)
        .where(
            SyncTask.operator_id == operator_id,
            SyncTask.source == source,
            SyncTask.purpose == "inventory",
        )
        .order_by(SyncTask.id.desc())
        .limit(1)
    )
    return OwnStationSync(available=True, task=task_item(task) if task else None)


@router.post("/api/v1/sync/tasks/me", status_code=202, response_model=SyncTaskItem)
def create_own_station_sync(body: SyncRequest, user: Actor, db: DB, request: Request):
    authorize_business_write(db, user, request, "applications.read")
    operator_id = own_operator_id(db, user)
    db.get(Operator, operator_id, with_for_update=True)
    binding = own_inventory_binding(db, operator_id)
    if binding is None:
        raise HTTPException(409, pull_unavailable_reason(db, operator_id))
    source, version = binding
    task = enqueue_task(db, user, operator_id, source, body, version)
    result = task_item(task)
    db.commit()
    return result


@router.post("/api/v1/sync/tasks", status_code=202, response_model=SyncAccepted)
def create_sync(body: SyncInput, user: Actor, db: DB, response: Response):
    if user.role != "regulator":
        raise HTTPException(403, "仅监管人员可管理同步")
    operator = db.get(Operator, body.operator_id, with_for_update=True)
    if not operator:
        raise HTTPException(404, "运营商不存在")
    config_version = None
    if body.purpose == "status" and (body.force_full or body.source == "demo"):
        raise HTTPException(409, "状态查询仅支持客户数据源，不能指定台账全量模式")
    if body.source == "demo":
        if body.force_full:
            raise HTTPException(409, "仅客户场站数据源支持全量拉取")
        if not settings.demo_mode:
            raise HTTPException(409, "当前环境未启用模拟同步")
    else:
        row = db.get(ChargingInterface, operator.id)
        config_version = row.version if row and row.approved_source else None
        if not sync_config(db, operator.id, body.source, body.purpose, config_version):
            raise HTTPException(409, "客户数据源未启用或未绑定该运营商")
    task = enqueue_task(db, user, body.operator_id, body.source, body, config_version)
    result = SyncAccepted.model_validate({"id": task.id, "status": task.status})
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get("/api/v1/sync/tasks", response_model=SyncTaskList)
def sync_tasks(
    user: SnapshotActor,
    db: SnapshotDB,
    response: Response,
    purpose: Literal["inventory", "status", "orders"] | None = None,
    request_key: str | None = Query(None, min_length=8, max_length=100),
):
    response.headers["Cache-Control"] = "no-store"
    if user.role != "regulator":
        raise HTTPException(403, "仅监管人员可管理同步")
    stmt = select(SyncTask).where(SyncTask.purpose.in_(["inventory", "orders", "status"]))
    if purpose:
        stmt = stmt.where(SyncTask.purpose == purpose)
    if request_key is not None:
        stmt = stmt.where(SyncTask.request_key == request_key)
    rows = db.scalars(stmt.order_by(SyncTask.id.desc()).limit(50))
    return SyncTaskList(items=[task_item(task) for task in rows])


@router.get("/api/v1/sync/operators", response_model=SyncOperatorChoices)
def operator_choices(user: SnapshotActor, db: SnapshotDB, response: Response):
    if user.role != "regulator":
        raise HTTPException(403, "仅监管人员可管理同步")
    response.headers["Cache-Control"] = "no-store"
    integration = settings.charging_integration
    customer = db.get(Operator, integration.local_operator_id) if integration else None
    customer_interface = None
    rows = db.scalars(
        select(ChargingInterface).where(ChargingInterface.approved_source.is_not(None))
    ).all()
    excluded = {row.operator_id for row in rows}
    sources = {}
    if integration and customer and customer.id not in excluded:
        customer_interface = CustomerInterfaceConfig(
            operator_name=customer.name,
            client_operator_id=integration.client_operator_id,
            upstream_operator_id=integration.upstream_operator_id,
            service_origin=service_origin(integration.base_url),
            authorized_districts=sorted(set(integration.area_codes.values())),
        )
        if customer.enabled:
            sources[integration.source] = customer.id
    if customer:
        excluded.add(customer.id)
    for row in rows:
        config = sync_config(db, row.operator_id, row.approved_source, "inventory", row.version)
        if config:
            sources[config.source] = row.operator_id
    preferred = next(iter(sources), None)
    return {
        "demo_enabled": settings.demo_mode,
        "customer_source": preferred,
        "customer_operator_id": sources.get(preferred),
        "customer_interface": customer_interface,
        "customer_sources": sources,
        "demo_excluded_operator_ids": sorted(excluded),
        "items": [
            {"id": oid, "name": name}
            for oid, name in db.execute(select(Operator.id, Operator.name).order_by(Operator.id))
        ],
    }


def regulator(user, response):
    response.headers["Cache-Control"] = "no-store"
    if user.role != "regulator":
        raise HTTPException(403, "仅监管人员可管理同步")
    require_global(user)


@router.get("/api/v1/sync/quality", response_model=SyncQuality)
def sync_quality(
    user: SnapshotActor,
    db: SnapshotDB,
    response: Response,
    operator_id: int = Query(gt=0),
    source: str = Query(min_length=1, max_length=50),
):
    regulator(user, response)
    config = source_config(db, operator_id, source)
    if not config:
        raise HTTPException(409, "客户数据源未启用或未绑定该运营商")
    return quality(db, config)


@router.put("/api/v1/sync/schedule", response_model=SyncQuality)
def configure_schedule(
    body: ScheduleInput,
    user: Actor,
    db: DB,
    request: Request,
    response: Response,
):
    regulator(user, response)
    authorize_business_write(db, user, request, "sync.write")
    db.get(Operator, body.operator_id, with_for_update=True)
    config = source_config(db, body.operator_id, body.source)
    if not config:
        raise HTTPException(409, "客户数据源未启用或未绑定该运营商")
    if body.orders_daily and not order_scope(db, config):
        raise HTTPException(409, "请先启用同一数据来源的拉取和订单推送")
    set_schedule(db, body, now())
    db.add(
        Audit(
            user_id=user.id,
            action="sync.schedule",
            object_id=body.operator_id,
            detail=body.model_dump(),
        )
    )
    result = quality(db, config)
    db.commit()
    return result


@router.get("/api/v1/sync/tasks/{task_id}/reconciliation", response_model=OrderReconciliation)
def reconciliation(task_id: int, user: SnapshotActor, db: SnapshotDB, response: Response):
    regulator(user, response)
    require(db, user, "orders.read")
    task = db.get(SyncTask, task_id)
    if (
        not task
        or task.purpose != "orders"
        or task.status != "succeeded"
        or not task.reconciliation
    ):
        raise HTTPException(404, "本次任务没有对账报告")
    return task.reconciliation
