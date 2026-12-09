from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.charging_interfaces import service_origin, sync_config
from app.config import settings
from app.contracts import OperatorList
from app.customer_charging import ChargingSyncError
from app.dependencies import DB, Actor, SnapshotActor
from app.models import ChargingInterface
from app.operational_contracts import SyncAccepted, SyncTaskList
from app.reporting import SnapshotDB

router = APIRouter()


class SyncInput(BaseModel):
    operator_id: int
    request_key: str = Field(min_length=8, max_length=100)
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


@router.post("/api/v1/sync/tasks", status_code=202, response_model=SyncAccepted)
def create_sync(body: SyncInput, user: Actor, db: DB, response: Response):
    from app.models import Audit, Operator
    from app.sync import enqueue_once

    if user.role != "regulator":
        raise HTTPException(403, "仅监管人员可管理同步")
    operator = db.get(Operator, body.operator_id, with_for_update=True)
    if not operator:
        raise HTTPException(404, "运营商不存在")
    config_version = None
    if body.source == "demo":
        if not settings.demo_mode:
            raise HTTPException(409, "当前环境未启用模拟同步")
    else:
        row = db.get(ChargingInterface, operator.id)
        config_version = row.version if row and row.approved_source else None
        if not sync_config(db, operator.id, body.source, "inventory", config_version):
            raise HTTPException(409, "客户数据源未启用或未绑定该运营商")
    try:
        task, created = enqueue_once(
            db, body.operator_id, body.request_key, source=body.source, config_version=config_version
        )
    except ChargingSyncError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "请求标识冲突") from exc
    if created:
        db.add(
            Audit(
                user_id=user.id,
                action="sync.enqueue",
                object_id=task.id,
                detail={"source": body.source},
            )
        )
    result = SyncAccepted.model_validate({"id": task.id, "status": task.status})
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get("/api/v1/sync/tasks", response_model=SyncTaskList)
def sync_tasks(
    user: SnapshotActor,
    db: SnapshotDB,
    response: Response,
    request_key: str | None = Query(None, min_length=8, max_length=100),
):
    response.headers["Cache-Control"] = "no-store"
    from app.models import SyncTask

    if user.role != "regulator":
        raise HTTPException(403, "仅监管人员可管理同步")
    stmt = select(SyncTask).where(SyncTask.purpose.in_(["inventory", "orders"]))
    if request_key is not None:
        stmt = stmt.where(SyncTask.request_key == request_key)
    rows = db.scalars(stmt.order_by(SyncTask.id.desc()).limit(50))
    return {
        "items": [
            {
                "id": t.id,
                "request_key": t.request_key,
                "source": t.source,
                "status": t.status,
                "operator_id": t.operator_id,
                "purpose": t.purpose,
                "query_day": t.query_day.isoformat() if t.query_day else None,
                "attempts": t.attempts,
                "error": t.error,
                "result": t.result,
                "created_at": t.created_at.isoformat(),
                "completed_at": t.completed_at.isoformat() if t.completed_at else None,
            }
            for t in rows
        ]
    }


@router.get("/api/v1/sync/operators", response_model=SyncOperatorChoices)
def operator_choices(user: SnapshotActor, db: SnapshotDB, response: Response):
    from app.models import Operator

    if user.role != "regulator":
        raise HTTPException(403, "仅监管人员可管理同步")
    response.headers["Cache-Control"] = "no-store"
    integration = settings.charging_integration
    customer = db.get(Operator, integration.local_operator_id) if integration else None
    customer_interface = None
    rows = db.scalars(select(ChargingInterface).where(ChargingInterface.approved_source.is_not(None))).all()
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
