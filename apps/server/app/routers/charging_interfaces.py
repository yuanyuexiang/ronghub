from datetime import datetime
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import distinct, func, select
from sqlalchemy.exc import IntegrityError

from app.authorization import authorize_business_write, permissions, require
from app.charging_interfaces import (
    InterfaceSubmission,
    candidate,
    crypto_box,
    last_inventory_success,
    legacy_config,
    own_inventory_binding,
    policy_hash,
    seal,
    service_origin,
    source_conflicts,
)
from app.customer_charging import ChargingSyncError
from app.dependencies import DB, Actor, SnapshotActor
from app.models import (
    Audit,
    ChargingInterface,
    ChargingPullHistory,
    Connector,
    Equipment,
    Operator,
    Station,
    SyncTask,
    now,
)
from app.reporting import SnapshotDB
from app.scopes import require_global
from app.sync import enqueue_once, lock_sync_source

router = APIRouter(prefix="/api/v1/charging-interfaces", tags=["charging-interfaces"])


class InterfaceStatus(BaseModel):
    operator_id: int
    operator_name: str
    status: Literal["pilot", "pending", "rejected", "approved", "paused"]
    version: int
    service_origin: str
    client_operator_id: str
    upstream_operator_id: str
    contact_name: str | None = None
    contact_phone: str | None = None
    authorized_districts: list[str]
    note: str | None = None
    submitted_at: datetime | None = None
    verification_status: str | None = None
    verification_note: str | None = None
    verified_stations: int | None = None
    review_ready: bool = False
    destination_ready: bool = False


class PullInventory(BaseModel):
    districts: list[str]
    stations: int
    equipment: int
    connectors: int


class PreviousPull(BaseModel):
    service_origin: str
    client_operator_id: str
    upstream_operator_id: str
    last_success_at: datetime
    inventory: PullInventory | None = None


class OwnInterface(BaseModel):
    operator_name: str
    submission_enabled: bool
    interface: InterfaceStatus | None
    pull_available: bool
    last_success_at: datetime | None = None
    previous_pull: PreviousPull | None = None


class InterfaceList(BaseModel):
    items: list[InterfaceStatus]


class InterfaceReview(BaseModel):
    action: Literal["verify", "approve", "reject", "pause"]
    version: int = Field(ge=1)
    note: str = Field(default="", max_length=300)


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


def review_ready(row, config, test) -> bool:
    return bool(
        config
        and test
        and row.policy_hash == policy_hash(config)
        and test.source == config.source
        and test.status == "succeeded"
        and test.result.get("stations", 0) > 0
        and test.result.get("invalid", 0) == 0
    )


def project(db, operator, row) -> InterfaceStatus | None:
    pilot = legacy_config(operator.id) if row is None else None
    if pilot:
        return InterfaceStatus(
            operator_id=operator.id,
            operator_name=operator.name,
            status="pilot",
            version=0,
            service_origin=service_origin(pilot.base_url),
            client_operator_id=pilot.client_operator_id,
            upstream_operator_id=pilot.upstream_operator_id,
            authorized_districts=sorted(set(pilot.area_codes.values())),
        )
    if not row:
        return None
    config = candidate(row)
    test = pending_verification(db, row) if row.status == "pending" else None
    return InterfaceStatus(
        operator_id=operator.id,
        operator_name=operator.name,
        status=row.status,
        version=row.version,
        service_origin=row.service_origin,
        client_operator_id=row.client_operator_id,
        upstream_operator_id=row.upstream_operator_id,
        contact_name=row.contact_name,
        contact_phone=row.contact_phone,
        note=row.note,
        submitted_at=row.submitted_at,
        authorized_districts=sorted(set(config.area_codes.values())) if config else [],
        destination_ready=config is not None,
        verification_status=test.status if test else None,
        verification_note=test.error if test else None,
        verified_stations=test.result.get("stations") if test else None,
        review_ready=review_ready(row, config, test),
    )


def own_company(db, user) -> Operator:
    if user.role != "operator" or user.operator_id is None:
        raise HTTPException(403, "仅运营商可办理本企业的接口申请")
    return db.get(Operator, user.operator_id)


def regulator(user):
    if user.role != "regulator":
        raise HTTPException(403, "仅监管人员可审核接口接入")
    require_global(user)


def previous_pull(db, operator_id: int, include_inventory: bool) -> PreviousPull | None:
    history = db.get(ChargingPullHistory, operator_id)
    if not history:
        return None
    inventory = None
    if include_inventory:
        rows = db.execute(
            select(
                Station.district,
                func.count(distinct(Station.id)),
                func.count(distinct(Equipment.id)),
                func.count(Connector.id),
            )
            .select_from(Station)
            .outerjoin(Equipment, Equipment.station_id == Station.id)
            .outerjoin(Connector, Connector.equipment_id == Equipment.id)
            .where(Station.operator_id == operator_id, Station.source == history.source)
            .group_by(Station.district)
            .order_by(Station.district)
        ).all()
        inventory = PullInventory(
            districts=[district for district, *_ in rows if district],
            stations=sum(stations for _, stations, _, _ in rows),
            equipment=sum(equipment for _, _, equipment, _ in rows),
            connectors=sum(connectors for _, _, _, connectors in rows),
        )
    return PreviousPull(
        service_origin=history.service_origin,
        client_operator_id=history.client_operator_id,
        upstream_operator_id=history.upstream_operator_id,
        last_success_at=history.last_success_at,
        inventory=inventory,
    )


@router.get("/me", response_model=OwnInterface)
def own_interface(user: SnapshotActor, db: SnapshotDB):
    operator = own_company(db, user)
    interface = project(db, operator, db.get(ChargingInterface, operator.id))
    binding = own_inventory_binding(db, operator.id)
    inventory_allowed = user.allowed_districts is None and "stations.read" in permissions(db, user)
    return OwnInterface(
        operator_name=operator.name,
        submission_enabled=crypto_box() is not None and user.allowed_districts is None,
        interface=interface,
        pull_available=binding is not None,
        last_success_at=(
            last_inventory_success(db, operator.id, binding[0])
            if binding and inventory_allowed
            else None
        ),
        previous_pull=(
            previous_pull(db, operator.id, inventory_allowed) if interface is None else None
        ),
    )


@router.post("/me", response_model=InterfaceStatus)
def submit(body: InterfaceSubmission, user: Actor, db: DB, request: Request):
    authorize_business_write(db, user, request, "applications.submit")
    require_global(user)
    operator = own_company(db, user)
    db.refresh(operator, with_for_update=True)
    if not operator.enabled:
        raise HTTPException(409, "当前企业已停用")
    row = db.get(ChargingInterface, operator.id)
    if body.version != (row.version if row else 0):
        raise HTTPException(409, "办理进度已更新，请刷新后再提交")
    if row and row.status in {"pending", "approved"}:
        raise HTTPException(409, "当前申请待审核或已启用，暂不能重新提交")
    if row is None:
        row = ChargingInterface(operator_id=operator.id, version=0)
        db.add(row)
    row.sealed_config = seal(body)
    row.service_origin = service_origin(body.base_url)
    row.client_operator_id, row.upstream_operator_id = (
        body.client_operator_id,
        body.upstream_operator_id,
    )
    row.contact_name, row.contact_phone = body.contact_name, body.contact_phone
    row.status, row.version = "pending", row.version + 1
    row.policy_hash = row.note = row.reviewed_at = None
    row.submitted_at = now()
    db.add(
        Audit(
            user_id=user.id,
            action="charging_interface.submit",
            object_id=operator.id,
            detail={"version": row.version},
        )
    )
    db.flush()
    result = project(db, operator, row)
    db.commit()
    return result


@router.get("", response_model=InterfaceList)
def applications(user: SnapshotActor, db: SnapshotDB):
    regulator(user)
    rows = db.execute(
        select(Operator, ChargingInterface)
        .join(ChargingInterface, ChargingInterface.operator_id == Operator.id)
        .order_by(
            (ChargingInterface.status == "pending").desc(), ChargingInterface.submitted_at.desc()
        )
    ).all()
    return {"items": [project(db, operator, row) for operator, row in rows]}


@router.post("/{operator_id}/review", response_model=InterfaceStatus)
def review(operator_id: int, body: InterfaceReview, user: Actor, db: DB, request: Request):
    authorize_business_write(db, user, request, "sync.write")
    regulator(user)
    require(db, user, "applications.review")
    operator = db.get(Operator, operator_id, with_for_update=True)
    row = db.get(ChargingInterface, operator_id)
    if not operator or not row:
        raise HTTPException(404, "接口接入申请不存在")
    expected = "approved" if body.action == "pause" else "pending"
    if body.version != row.version or row.status != expected:
        raise HTTPException(409, "办理进度已更新，请刷新后再操作")
    config = candidate(row) if body.action in {"verify", "approve"} else None
    if body.action in {"verify", "approve"}:
        if config is None:
            raise HTTPException(409, "服务地址未获部署授权或凭据不可用")
        if not operator.enabled:
            raise HTTPException(409, "该运营商已停用")
        lock_sync_source(db, config.source)
        pilot = legacy_config(operator_id)
        assigned = row.approved_source or (pilot.source if pilot else None)
        if (assigned and assigned != config.source) or source_conflicts(db, config):
            raise HTTPException(409, "数据源归属与现有台账绑定冲突")
    if body.action == "verify":
        row.policy_hash = policy_hash(config)
        enqueue(db, row, config, "verify")
    else:
        note = body.note.strip()
        if body.action in {"reject", "pause"} and not note:
            raise HTTPException(422, "请填写处理原因")
        if body.action == "approve":
            if not review_ready(row, config, pending_verification(db, row)):
                raise HTTPException(409, "请先完成接口校验并核对场站归属")
            row.approved_source = config.source
        row.status = {"approve": "approved", "reject": "rejected", "pause": "paused"}[body.action]
        row.note, row.reviewed_at = note or None, now()
        row.version += 1
        if body.action == "approve":
            enqueue(db, row, config, "inventory")
    db.add(
        Audit(
            user_id=user.id,
            action=f"charging_interface.{body.action}",
            object_id=operator_id,
            detail={"version": row.version},
        )
    )
    try:
        db.flush()
        result = project(db, operator, row)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "数据源已绑定，请重新核对运营商归属") from exc
    return result


def enqueue(db, row, config, purpose):
    try:
        enqueue_once(
            db,
            row.operator_id,
            uuid4().hex,
            source=config.source,
            purpose=purpose,
            config_version=row.version,
        )
    except ChargingSyncError as exc:
        raise HTTPException(409, str(exc)) from exc
