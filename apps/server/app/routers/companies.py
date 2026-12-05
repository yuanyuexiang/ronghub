"""Operator company profiles, private contacts and audited demonstration maintenance."""

import csv
import io
from collections import defaultdict
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import case, func, literal, select, union_all
from sqlalchemy.exc import IntegrityError

from app.authorization import permissions, require
from app.company_contracts import CompanyDetail, CompanyList, CompanyProfile, CompanySummary
from app.config import settings
from app.dependencies import DB, Actor, SnapshotActor
from app.models import (
    Audit,
    EnergyRecord,
    Equipment,
    Operator,
    Registration,
    RegistrationAction,
    Station,
    User,
)
from app.reporting import SnapshotDB
from app.routers.statistics import csv_cell
from app.scopes import company_scope, districts, station_scope
from app.sessions import revoke_users

EXPORT_LIMIT = 10000
CSV = {200: {"content": {"text/csv": {"schema": {"type": "string", "format": "binary"}}}}}

router = APIRouter(prefix="/api/v1/companies", tags=["companies"])


class ContactInput(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    phone: str = Field(min_length=1, max_length=80)
    email: str = Field(default="", max_length=150)
    position: str = Field(default="", max_length=100)
    primary: bool = False

    @field_validator("name", "phone")
    @classmethod
    def nonblank(cls, v):
        if not v.strip():
            raise ValueError("联系人姓名与电话不能为空")
        return v.strip()


class ProfileInput(BaseModel):
    version: int = Field(ge=1)
    name: str = Field(min_length=1, max_length=150)
    credit_code: str | None = Field(default=None, pattern=r"^[0-9A-Z]{18}$")
    registration_address: str = Field(default="", max_length=255)
    legal_representative: str = Field(default="", max_length=100)
    service_phone: str = Field(default="", max_length=80)
    contacts: list[ContactInput] = Field(default_factory=list, max_length=10)

    @field_validator("credit_code", mode="before")
    @classmethod
    def normalize_code(cls, v):
        return str(v).strip().upper() or None if v is not None else None

    @field_validator("name")
    @classmethod
    def nonblank(cls, v):
        if not v.strip():
            raise ValueError("企业名称不能为空")
        return v.strip()

    @model_validator(mode="after")
    def primary_contact(self):
        if sum(c.primary for c in self.contacts) > 1:
            raise ValueError("最多设置一个主要联系人")
        return self


class StatusInput(BaseModel):
    version: int = Field(ge=1)
    enabled: bool
    reason: str = Field(min_length=1, max_length=1000)


def scoped(stmt, user):
    if user.role not in {"regulator", "operator"}:
        raise HTTPException(403, "无权查看企业私有资料")
    return company_scope(stmt, user)


def access(db, user, oid, lock=False):
    stmt = scoped(select(Operator).where(Operator.id == oid), user)
    op = db.scalar(stmt.with_for_update() if lock else stmt)
    if not op:
        raise HTTPException(404, "企业不存在或不可访问")
    return op


def output(op, private=False):
    data = {
        "id": op.id,
        "name": op.name,
        "credit_code": op.credit_code,
        "enabled": op.enabled,
        "version": op.version,
    }
    if private:
        data.update(
            registration_address=op.registration_address,
            legal_representative=op.legal_representative,
            service_phone=op.service_phone,
            contacts=op.contacts,
        )
    return data


def demo_only():
    if not settings.demo_mode:
        raise HTTPException(409, "企业资料维护与启停规则暂限演示环境")


def filtered(user, q, credit_code, enabled):
    stmt = scoped(select(Operator), user)
    if q:
        stmt = stmt.where(Operator.name.icontains(q, autoescape=True))
    if credit_code:
        stmt = stmt.where(Operator.credit_code == credit_code.strip().upper())
    if enabled is not None:
        stmt = stmt.where(Operator.enabled == enabled)
    return stmt


def enrolled_accounts(db, company_ids):
    approvals = (
        select(
            Registration.operator_id, Registration.username, func.max(RegistrationAction.created_at)
        )
        .join(RegistrationAction, RegistrationAction.registration_id == Registration.id)
        .where(
            Registration.operator_id.in_(company_ids),
            Registration.status == "approved",
            RegistrationAction.action == "approve",
        )
        .group_by(Registration.operator_id, Registration.username)
    )
    return {oid: (account, stamp.isoformat()) for oid, account, stamp in db.execute(approvals)}


def energy_ranks(db, user, rank_date, company_ids):
    require(db, user, "statistics.read")
    total_kwh = func.sum(EnergyRecord.kwh)
    authorized_totals = station_scope(
        select(
            Station.operator_id,
            EnergyRecord.source,
            total_kwh.label("kwh"),
            func.dense_rank()
            .over(partition_by=EnergyRecord.source, order_by=total_kwh.desc())
            .label("rank"),
        )
        .join(EnergyRecord, EnergyRecord.station_id == Station.id)
        .where(EnergyRecord.day == rank_date, EnergyRecord.eligible.is_(True))
        .group_by(Station.operator_id, EnergyRecord.source),
        user,
    ).subquery()
    stmt = select(authorized_totals).where(authorized_totals.c.operator_id.in_(company_ids))
    results = defaultdict(list)
    for oid, source, kwh, rank in db.execute(stmt.order_by(authorized_totals.c.source)):
        results[oid].append({"source": source, "rank": rank, "kwh": str(kwh)})
    return results


STATES = {"pending": "submitted", "rejected": "rejected"}
STATE_LABELS = {
    "pending": "待审核",
    "rejected": "已驳回",
    "approved": "已通过",
    "disabled": "已停用",
}


def latest_changes(db, company_ids):
    """Most recent profile or status change per company, with the acting account."""
    latest = (
        select(Audit.object_id, func.max(Audit.id).label("audit_id"))
        .where(
            Audit.object_id.in_(company_ids),
            Audit.action.in_(["company.update", "company.status"]),
        )
        .group_by(Audit.object_id)
        .subquery()
    )
    rows = db.execute(
        select(latest.c.object_id, Audit.created_at, User.username)
        .join(Audit, Audit.id == latest.c.audit_id)
        .outerjoin(User, User.id == Audit.user_id)
    )
    return {oid: (stamp.isoformat(), who) for oid, stamp, who in rows}


def registration_rows(db, ids):
    """Pending and rejected applications shown in the same directory (prototype fPUpVY2BW)."""
    if not ids:
        return {}
    latest = (
        select(RegistrationAction.registration_id, func.max(RegistrationAction.id).label("aid"))
        .where(RegistrationAction.registration_id.in_(ids))
        .group_by(RegistrationAction.registration_id)
        .subquery()
    )
    changes = {
        rid: (stamp.isoformat(), who)
        for rid, stamp, who in db.execute(
            select(latest.c.registration_id, RegistrationAction.created_at, User.username)
            .join(RegistrationAction, RegistrationAction.id == latest.c.aid)
            .outerjoin(User, User.id == RegistrationAction.actor_id)
        )
    }
    return {
        r.id: {
            "kind": "registration",
            "id": r.id,
            "name": r.company_name,
            "credit_code": r.credit_code,
            "enabled": False,
            "version": r.version,
            "state": "pending" if r.status == "submitted" else "rejected",
            "admin_username": r.username,
            "enrolled_at": None,
            "modified_at": changes.get(r.id, (None, None))[0],
            "modified_by": changes.get(r.id, (None, None))[1],
            "energy_ranks": [],
            "station_count": None,
            "equipment_count": None,
        }
        for r in db.scalars(select(Registration).where(Registration.id.in_(ids)))
    }


def company_states(state: str = Query("", max_length=60)) -> frozenset[str]:
    """Prototype fPUpVY2BW filters 状态 as a multi-select: a comma list, empty meaning all."""
    chosen = frozenset(item for item in state.split(",") if item)
    if chosen - set(STATE_LABELS):
        raise HTTPException(422, "不支持的企业状态")
    return chosen


def catalogue(db, user, q, credit_code, enabled, state):
    scoped(select(Operator.id), user)  # Check the role even when only registrations were requested.
    if isinstance(state, str):
        state = frozenset([state] if state else [])
    chosen = state or frozenset(STATE_LABELS)
    accounts = chosen & {"approved", "disabled"}
    enrolling = sorted(STATES[key] for key in chosen & set(STATES))
    if enabled is not None:
        # An explicit account flag keeps only companies with that flag.
        accounts &= {"approved" if enabled else "disabled"}
        enrolling = []
    elif len(accounts) == 1:
        enabled = "approved" in accounts
    global_regulator = user.role == "regulator" and districts(user) is None
    parts = []
    if accounts:
        parts.append(
            filtered(user, q, credit_code, enabled).with_only_columns(
                literal("company").label("kind"),
                Operator.id.label("ref"),
                literal(1).label("grp"),
                Operator.id.label("sort_id"),
            )
        )
    if global_regulator and enrolling and "registrations.read" in permissions(db, user):
        wanted = enrolling
        reg = select(
            literal("registration").label("kind"),
            Registration.id.label("ref"),
            case((Registration.status == "submitted", 0), else_=2).label("grp"),
            (-Registration.id).label("sort_id"),
        ).where(Registration.status.in_(wanted))
        if q:
            reg = reg.where(Registration.company_name.icontains(q, autoescape=True))
        if credit_code:
            reg = reg.where(Registration.credit_code == credit_code.strip().upper())
        parts.append(reg)
    if not parts:
        return None
    return (union_all(*parts) if len(parts) > 1 else parts[0]).subquery()


def catalogue_items(db, user, page_rows, rank_date):
    global_regulator = user.role == "regulator" and districts(user) is None
    company_ids = [ref for kind, ref in page_rows if kind == "company"]
    companies = {
        op.id: op for op in db.scalars(select(Operator).where(Operator.id.in_(company_ids)))
    }
    registrations = registration_rows(
        db, [ref for kind, ref in page_rows if kind == "registration"]
    )
    enrollment = enrolled_accounts(db, company_ids) if global_regulator else {}
    changes = latest_changes(db, company_ids)
    rankings = energy_ranks(db, user, rank_date, company_ids) if rank_date is not None else {}
    stock = station_scope(
        select(Station.id, Station.operator_id).where(
            Station.operator_id.in_(company_ids),
            Station.status.in_(["access_approved", "accepted", "operating"]),
        ),
        user,
    ).subquery()
    counts = {
        oid: (sites, devices)
        for oid, sites, devices in db.execute(
            select(
                stock.c.operator_id, func.count(func.distinct(stock.c.id)), func.count(Equipment.id)
            )
            .select_from(stock)
            .outerjoin(Equipment, Equipment.station_id == stock.c.id)
            .group_by(stock.c.operator_id)
        )
    }
    items = []
    for kind, ref in page_rows:
        if kind == "registration":
            items.append(registrations[ref])
            continue
        op = companies[ref]
        items.append(
            {
                **output(op),
                "kind": "company",
                "state": "approved" if op.enabled else "disabled",
                "admin_username": enrollment.get(op.id, (None, None))[0],
                "enrolled_at": enrollment.get(op.id, (None, None))[1],
                "modified_at": changes.get(op.id, (None, None))[0],
                "modified_by": changes.get(op.id, (None, None))[1],
                "energy_ranks": rankings.get(op.id, []),
                "station_count": counts.get(op.id, (0, 0))[0],
                "equipment_count": counts.get(op.id, (0, 0))[1],
            }
        )
    return items


@router.get("", response_model=CompanyList)
def listing(
    user: SnapshotActor,
    db: SnapshotDB,
    q: str = Query("", max_length=150),
    credit_code: str = Query("", max_length=18),
    enabled: bool | None = None,
    state: Annotated[frozenset[str], Depends(company_states)] = frozenset(),
    rank_date: date | None = None,
    page: int = Query(1, ge=1, le=2147483647),
):
    merged = catalogue(db, user, q, credit_code, enabled, state)
    if merged is None:
        return {"items": [], "total": 0}
    page_rows = db.execute(
        select(merged.c.kind, merged.c.ref)
        .order_by(merged.c.grp, merged.c.sort_id)
        .offset((page - 1) * 20)
        .limit(20)
    ).all()
    return {
        "items": catalogue_items(db, user, page_rows, rank_date),
        "total": db.scalar(select(func.count()).select_from(merged)),
    }


@router.get("/export", response_class=Response, responses=CSV)
def export(
    user: SnapshotActor,
    db: SnapshotDB,
    q: str = Query("", max_length=150),
    credit_code: str = Query("", max_length=18),
    enabled: bool | None = None,
    state: Annotated[frozenset[str], Depends(company_states)] = frozenset(),
    rank_date: date | None = None,
):
    selected = catalogue(db, user, q, credit_code, enabled, state)
    rows = (
        db.execute(
            select(selected.c.kind, selected.c.ref)
            .order_by(selected.c.grp, selected.c.sort_id)
            .limit(EXPORT_LIMIT + 1)
        ).all()
        if selected is not None
        else []
    )
    if len(rows) > EXPORT_LIMIT:
        raise HTTPException(422, "单次最多导出10000条，请缩小查询范围；未截断导出")
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    if user.role == "regulator":
        writer.writerow(
            [
                "企业名称",
                "统一社会信用代码",
                "接入场站数量",
                "接入设备数量",
                "电量排名",
                "企业状态",
                "管理员账号",
                "入驻时间",
                "修改人",
                "修改时间",
            ]
        )
        for item in catalogue_items(db, user, rows, rank_date):
            rank = " / ".join(
                f"{entry['source']}：第{entry['rank']}名（{entry['kwh']}度）"
                for entry in item["energy_ranks"]
            )
            writer.writerow(
                [
                    csv_cell(value)
                    for value in (
                        item["name"],
                        item["credit_code"],
                        item["station_count"],
                        item["equipment_count"],
                        rank,
                        STATE_LABELS[item["state"]],
                        item["admin_username"],
                        item["enrolled_at"],
                        item["modified_by"],
                        item["modified_at"],
                    )
                ]
            )
    else:
        # Existing operator exports keep the company's own profile columns.
        writer.writerow(["企业名称", "信用代码", "账号状态", "注册地址", "客服电话"])
        companies = {
            op.id: op
            for op in db.scalars(select(Operator).where(Operator.id.in_([ref for _, ref in rows])))
        }
        for _, ref in rows:
            op = companies[ref]
            writer.writerow(
                [
                    csv_cell(value)
                    for value in (
                        op.name,
                        op.credit_code or "尚未补充",
                        "正常" if op.enabled else "停用",
                        op.registration_address,
                        op.service_phone,
                    )
                ]
            )
    db.add(
        Audit(
            user_id=user.id,
            action="company.export",
            detail={"rows": len(rows), "q": q, "credit_code": credit_code},
        )
    )
    db.commit()
    return Response(
        "\ufeff" + buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="ronghub-companies.csv"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/{company_id}", response_model=CompanyDetail)
def detail(company_id: int, user: SnapshotActor, db: SnapshotDB):
    op = access(db, user, company_id)
    return {
        **output(op, True),
        "history": [
            {"action": a.action, "detail": a.detail, "created_at": a.created_at.isoformat()}
            for a in db.scalars(
                select(Audit)
                .where(
                    Audit.object_id == op.id, Audit.action.in_(["company.update", "company.status"])
                )
                .order_by(Audit.id.desc())
                .limit(100)
            )
        ],
    }


@router.patch("/{company_id}", response_model=CompanyProfile)
def edit(company_id: int, body: ProfileInput, user: Actor, db: DB):
    demo_only()
    op = access(db, user, company_id, True)
    if op.version != body.version:
        raise HTTPException(409, "企业资料已更新，请刷新后再维护")
    before = output(op, True)
    for key, value in body.model_dump(exclude={"version"}).items():
        setattr(op, key, value)
    op.version += 1
    db.add(
        Audit(
            user_id=user.id,
            action="company.update",
            object_id=op.id,
            detail={"before": before, "after": output(op, True)},
        )
    )
    result = CompanyProfile.model_validate(output(op, True))
    try:
        db.commit()
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(409, "企业名称或信用代码已被使用") from e
    return result


@router.post("/{company_id}/status", response_model=CompanySummary)
def status(company_id: int, body: StatusInput, user: Actor, db: DB):
    demo_only()
    if user.role != "regulator":
        raise HTTPException(403, "仅监管人员可启停企业账号")
    op = access(db, user, company_id, True)
    if op.version != body.version:
        raise HTTPException(409, "企业版本已变化，请刷新")
    if not body.reason.strip():
        raise HTTPException(422, "请填写启停原因")
    if not body.enabled:
        revoke_users(db, select(User.id).where(User.operator_id == op.id))
    before = op.enabled
    op.enabled = body.enabled
    op.version += 1
    db.add(
        Audit(
            user_id=user.id,
            action="company.status",
            object_id=op.id,
            detail={"before": before, "after": op.enabled, "reason": body.reason.strip()},
        )
    )
    result = CompanySummary.model_validate(output(op))
    db.commit()
    return result
