from datetime import datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import distinct, func, select

from app.authorization import authorize_business_write, permissions, require
from app.charging_interfaces import (
    CREDENTIALS,
    InterfaceSubmission,
    candidate,
    complete_submission,
    configured_source,
    crypto_box,
    destination_issue,
    last_inventory_success,
    legacy_config,
    own_inventory_binding,
    pending_verification,
    policy_hash,
    saved_fields,
    seal,
    service_origin,
)
from app.charging_revisions import ConfigEvent, config_events
from app.dependencies import DB, Actor, SnapshotActor
from app.models import (
    Audit,
    ChargingInterface,
    ChargingInterfaceChange,
    ChargingPullHistory,
    ChargingPushChannel,
    Connector,
    Equipment,
    Operator,
    Station,
    SyncTask,
    now,
)
from app.operational_contracts import StationPullSummary
from app.pull_verification import schedule_verification
from app.reporting import SnapshotDB
from app.scopes import require_global

router = APIRouter(prefix="/api/v1/charging-interfaces", tags=["charging-interfaces"])


class PullDetails(BaseModel):
    operator_id: int
    operator_name: str
    status: Literal["pilot", "pending", "blocked", "failed", "rejected", "approved", "paused"]
    version: int
    service_origin: str
    client_operator_id: str
    upstream_operator_id: str
    contact_name: str | None = None
    contact_phone: str | None = None
    authorized_districts: list[str]
    note: str | None = None
    submitted_at: datetime | None = None
    credentials_saved: bool = False


class InterfaceStatus(PullDetails):
    effective: PullDetails | None = None
    changed_fields: list[str] = Field(default_factory=list)
    verification_status: str | None = None
    verification_note: str | None = None
    verified_stations: int | None = None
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
    inventory: PullInventory | None = None
    latest_pull: StationPullSummary | None = None
    sync_status: str | None = None
    sync_at: datetime | None = None
    events: list[ConfigEvent] = Field(default_factory=list)


class InterfaceList(BaseModel):
    items: list[InterfaceStatus]


class InterfaceReview(BaseModel):
    action: Literal["pause"]
    version: int = Field(ge=1)
    note: str = Field(default="", max_length=300)


def submitted_fields(db, row) -> list[str]:
    # Show which fields were submitted, never whether an entered key matches a stored one.
    submission = db.scalar(
        select(Audit.detail)
        .where(
            Audit.object_id == row.operator_id,
            Audit.action.in_(["charging_interface.submit", "charging_interface.submit_change"]),
        )
        .order_by(Audit.id.desc())
        .limit(1)
    )
    version = row.version - 1 if row.status in {"failed", "rejected"} else row.version
    if submission and submission.get("version") == version:
        return submission.get("fields", [])
    return []


def project(db, operator, row) -> InterfaceStatus | None:
    pilot = legacy_config(operator.id) if row is None else None
    if pilot:
        return InterfaceStatus(
            operator_id=operator.id,
            operator_name=operator.name,
            status="pilot",
            credentials_saved=True,
            version=0,
            service_origin=service_origin(pilot.base_url),
            client_operator_id=pilot.client_operator_id,
            upstream_operator_id=pilot.upstream_operator_id,
            authorized_districts=sorted(set(pilot.area_codes.values())),
        )
    if not row:
        return None
    effective = None
    if isinstance(row, ChargingInterfaceChange):
        effective = project(db, operator, db.get(ChargingInterface, operator.id))
    elif not row.approved_source and legacy_config(operator.id):
        effective = project(db, operator, None)
    config = candidate(row)
    test = pending_verification(db, row) if row.status == "pending" else None
    blocked = row.status in {"pending", "approved"} and not config
    policy_changed = row.status == "approved" and config and row.policy_hash != policy_hash(config)
    if blocked:
        check_note = destination_issue(row)
    elif policy_changed:
        check_note = "平台的拉取授权范围已变更，请核对配置后重新保存并校验。"
    else:
        check_note = test.error if test else None
    return InterfaceStatus(
        operator_id=operator.id,
        operator_name=operator.name,
        status="blocked" if blocked or policy_changed else row.status,
        effective=effective,
        changed_fields=submitted_fields(db, row) if effective else [],
        credentials_saved=bool(saved_fields(row, operator.id)),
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
        verification_note=check_note,
        verified_stations=test.result.get("stations") if test else None,
    )


def own_company(db, user) -> Operator:
    if user.role != "operator" or user.operator_id is None:
        raise HTTPException(403, "仅运营商可维护本企业的接口配置")
    return db.get(Operator, user.operator_id)


def regulator(user):
    if user.role != "regulator":
        raise HTTPException(403, "仅监管人员可管理拉取记录")
    require_global(user)


def inventory_summary(db, operator_id, source):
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
        .where(Station.operator_id == operator_id, Station.source == source)
        .group_by(Station.district)
        .order_by(Station.district)
    ).all()
    return PullInventory(
        districts=[district for district, *_ in rows if district],
        stations=sum(stations for _, stations, _, _ in rows),
        equipment=sum(equipment for _, _, equipment, _ in rows),
        connectors=sum(connectors for _, _, _, connectors in rows),
    )


def previous_pull(history, inventory):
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
    row = db.get(ChargingInterfaceChange, operator.id) or db.get(ChargingInterface, operator.id)
    interface = project(db, operator, row)
    binding = own_inventory_binding(db, operator.id)
    source = configured_source(db, operator.id)
    history = db.get(ChargingPullHistory, operator.id) if not source else None
    inventory = latest = last_success = None
    if user.allowed_districts is None and "stations.read" in permissions(db, user):
        if source or history:
            inventory = inventory_summary(db, operator.id, source or history.source)
        if source:
            last_success = last_inventory_success(db, operator.id, source)
            latest = db.scalar(
                select(SyncTask)
                .where(
                    SyncTask.operator_id == operator.id,
                    SyncTask.source == source,
                    SyncTask.purpose == "inventory",
                )
                .order_by(SyncTask.id.desc())
                .limit(1)
            )
    return OwnInterface(
        operator_name=operator.name,
        submission_enabled=operator.enabled
        and crypto_box() is not None
        and user.allowed_districts is None,
        interface=interface,
        pull_available=binding is not None,
        last_success_at=last_success,
        latest_pull=StationPullSummary.model_validate(latest, from_attributes=True) if latest else None,
        sync_status=latest.status if latest else None,
        sync_at=(latest.completed_at or latest.created_at) if latest else None,
        inventory=inventory,
        previous_pull=previous_pull(history, inventory) if history else None,
        events=config_events(db, operator.id, "charging_interface"),
    )


@router.post("/me", response_model=InterfaceStatus)
def submit(body: InterfaceSubmission, user: Actor, db: DB, request: Request):
    authorize_business_write(db, user, request, "applications.submit")
    require_global(user)
    operator = own_company(db, user)
    db.refresh(operator, with_for_update=True)
    if not operator.enabled:
        raise HTTPException(409, "当前企业已停用")
    live = db.get(ChargingInterface, operator.id)
    change = db.get(ChargingInterfaceChange, operator.id)
    row = change or live
    if body.version != (row.version if row else 0):
        raise HTTPException(409, "办理进度已更新，请刷新后再提交")
    if row and row.status == "pending":
        task = pending_verification(db, row)
        if task and task.status in {"pending", "running", "retry"}:
            raise HTTPException(409, "正在校验接口配置，请等待校验完成")
    # A failed change can be corrected without touching the active connection.
    is_change = bool(
        change
        or (live and live.status == "approved")
        or (not (live and live.approved_source) and legacy_config(operator.id))
    )
    retained = (
        submitted_fields(db, row)
        if is_change and row and row.status in {"pending", "failed", "rejected"}
        else []
    )
    fields = [
        name
        for name in ("base_url", *CREDENTIALS)
        if getattr(body, name) is not None or name in retained
    ]
    baseline = live if is_change and live and live.approved_source else row
    fields.extend(
        name
        for name in ("client_operator_id", "upstream_operator_id", "contact_name", "contact_phone")
        if not baseline or getattr(baseline, name) != getattr(body, name)
    )
    if not fields and live and live.status == "approved" and own_inventory_binding(db, operator.id):
        raise HTTPException(422, "请先修改配置")
    body = complete_submission(body, row, operator.id)
    push = db.get(ChargingPushChannel, operator.id, with_for_update=True)
    if push:
        from app.charging_push import unseal

        for mode, blob in (("test", push.test_credentials), ("live", push.active_credentials)):
            stored = unseal(crypto_box(), blob, operator.id, mode)
            if stored and any(getattr(stored, key) == getattr(body, key) for key in CREDENTIALS):
                raise HTTPException(422, "主动拉取和主动推送须分别使用独立凭据")
    if live and live.status == "approved" and not change:
        row = ChargingInterfaceChange(operator_id=operator.id, version=live.version)
        db.add(row)
    elif not row:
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
            action="charging_interface.submit_change" if is_change else "charging_interface.submit",
            object_id=operator.id,
            detail={"version": row.version, "fields": fields},
        )
    )
    db.flush()
    schedule_verification(db, operator, row)
    db.flush()
    result = project(db, operator, row)
    db.commit()
    return result


@router.get("", response_model=InterfaceList)
def applications(user: SnapshotActor, db: SnapshotDB):
    regulator(user)
    rows = db.execute(
        select(Operator, ChargingInterface, ChargingInterfaceChange)
        .join(ChargingInterface, ChargingInterface.operator_id == Operator.id)
        .outerjoin(ChargingInterfaceChange, ChargingInterfaceChange.operator_id == Operator.id)
        .order_by(
            (
                func.coalesce(ChargingInterfaceChange.status, ChargingInterface.status) == "pending"
            ).desc(),
            func.coalesce(
                ChargingInterfaceChange.submitted_at, ChargingInterface.submitted_at
            ).desc(),
        )
    )
    return {"items": [project(db, operator, change or row) for operator, row, change in rows]}


@router.post("/{operator_id}/review", response_model=InterfaceStatus)
def review(operator_id: int, body: InterfaceReview, user: Actor, db: DB, request: Request):
    authorize_business_write(db, user, request, "sync.write")
    regulator(user)
    require(db, user, "applications.review")
    operator = db.get(Operator, operator_id, with_for_update=True)
    live = db.get(ChargingInterface, operator_id)
    change = db.get(ChargingInterfaceChange, operator_id)
    if not operator or not live:
        raise HTTPException(404, "接口配置不存在")
    if body.version != live.version or live.status != "approved":
        raise HTTPException(409, "配置已更新，请刷新后再操作")
    if not body.note.strip():
        raise HTTPException(422, "请填写暂停原因")
    if change:
        live.version = change.version
        db.delete(change)
    live.status = "paused"
    live.note, live.reviewed_at = body.note.strip(), now()
    live.version += 1
    db.add(
        Audit(
            user_id=user.id,
            action="charging_interface.pause",
            object_id=operator_id,
            detail={"version": live.version, "note": live.note},
        )
    )
    db.flush()
    result = project(db, operator, live)
    db.commit()
    return result
