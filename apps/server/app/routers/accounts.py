import csv
import io
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import aliased

from app import sms
from app import staff_applications as staff
from app.account_contracts import (
    ManagedAccountList,
    ManagedAccountResponse,
    Role,
    RoleCatalogResponse,
    RoleOptionsResponse,
    RoleProfileResponse,
)
from app.authorization import BASE, LABELS, normalize_grants, permissions, require
from app.config import settings
from app.contracts import OkResponse
from app.dependencies import DB, Actor, SnapshotActor, passwords
from app.menu_grants_v1 import expand_menu_grants
from app.models import (
    Audit,
    Operator,
    Registration,
    RoleProfile,
    StaffApplication,
    User,
    VerifiedPhone,
)
from app.password_management import NewPassword, session_active
from app.reporting import SnapshotDB
from app.routers.statistics import csv_cell, csv_response
from app.scopes import accounts_scope, company_scope, districts, require_global, validate_delegation
from app.sessions import revoke_users

router = APIRouter(tags=["authorization"])


class ProfileInput(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    base_role: str
    permissions: list[str] = Field(max_length=100)
    by_menu: bool = Field(default=False, description="按菜单配置角色，自动包含本身份的页面操作")

    @model_validator(mode="after")
    def expand_grants(self):
        self.permissions = normalize_grants(self.base_role, self.permissions)
        if self.by_menu:
            self.permissions = expand_menu_grants(self.base_role, self.permissions)
        return self


class ProfileEdit(ProfileInput):
    version: int = Field(ge=1)


class DistrictInput(BaseModel):
    allowed_districts: list[str] | None = Field(default=None, max_length=50)

    @field_validator("allowed_districts")
    @classmethod
    def normalize_districts(cls, value):
        if value is None:
            return None
        if any(not name.strip() or len(name.strip()) > 50 for name in value):
            raise ValueError("区域名称须为1至50字符")
        return sorted({name.strip() for name in value})


class AccountEdit(DistrictInput):
    version: int = Field(ge=1)
    role_profile_id: int
    enabled: bool
    reason: str = Field(min_length=1, max_length=1000)


class AccountInput(DistrictInput):
    username: str = Field(min_length=3, max_length=100, pattern=r"^[A-Za-z0-9_.-]+$")
    password: NewPassword = Field(
        description="管理员设置的临时密码；新账号首次登录必须修改",
    )

    @field_validator("password")
    @classmethod
    def nonblank_password(cls, value):
        if not value.strip():
            raise ValueError("临时密码不能全部为空白")
        return value

    role_profile_id: int
    operator_id: int | None = None


def admin(user):
    if user.role != "regulator":
        raise HTTPException(403, "仅监管管理员可配置账号与权限")


def mutation_admin(user, db, capability):
    # Serialize grant/revocation writes, then re-read the issuer before delegating.
    db.execute(text("SELECT pg_advisory_xact_lock(78230012)"))
    db.expire_all()
    db.refresh(user)
    if not user.enabled:
        raise HTTPException(401, "账号已停用")
    admin(user)
    require(db, user, capability)
    if capability == "roles.manage":
        require_global(user)


def demo_only():
    if not settings.demo_mode:
        raise HTTPException(409, "授权配置暂限演示环境")


def profile_output(p):
    return {
        "id": p.id,
        "name": p.name,
        "base_role": p.base_role,
        "permissions": p.permissions,
        "version": p.version,
    }


def validate_grant(db, user, role, grants):
    if role not in BASE or not set(grants).issubset(BASE[role]):
        raise HTTPException(422, "权限超出基础角色边界")
    if "stations.read" not in grants:
        raise HTTPException(422, "当前工作台要求保留场站查看基础权限")
    for cap in grants:
        if (
            cap.startswith(
                (
                    "subsidy.",
                    "applications.",
                    "ratings.",
                    "inspections.",
                    "hazards.",
                    "alerts.",
                    "content.",
                )
            )
            and not cap.endswith(".read")
            or cap.endswith((".write", ".reply", ".status", ".export", ".review"))
        ):
            read = cap.split(".")[0] + ".read"
            if read not in grants:
                raise HTTPException(422, "办理或导出权限需要同时具备查看权限")
    if (
        set(grants).intersection(
            {
                "content.create",
                "content.edit",
                "content.publish",
                "content.withdraw",
                "content.delete",
                "content.export",
            }
        )
        and "content.manage" not in grants
    ):
        raise HTTPException(422, "内容办理权限需要同时具备草稿与历史查看权限")
    if not set(grants).issubset(permissions(db, user)):
        raise HTTPException(403, "不能下发自身未持有的权限")


def audit(db, user, action, oid, before, after):
    db.add(
        Audit(
            user_id=user.id, action=action, object_id=oid, detail={"before": before, "after": after}
        )
    )


def last_changes(db, ids, actions):
    if not ids:
        return {}
    latest = (
        select(Audit.object_id, func.max(Audit.id).label("audit_id"))
        .where(Audit.object_id.in_(ids), Audit.action.in_(actions))
        .group_by(Audit.object_id)
        .subquery()
    )
    return {
        oid: {"modified_at": changed.isoformat(), "modified_by": username}
        for oid, changed, username in db.execute(
            select(latest.c.object_id, Audit.created_at, User.username)
            .join(Audit, Audit.id == latest.c.audit_id)
            .join(User, User.id == Audit.user_id)
        )
    }


@router.get("/api/v1/roles", response_model=RoleCatalogResponse)
def roles(user: SnapshotActor, db: SnapshotDB):
    admin(user)
    own = permissions(db, user)
    profiles = [
        p
        for p in db.scalars(select(RoleProfile).order_by(RoleProfile.id))
        if set(p.permissions).issubset(own)
    ]
    ids = [p.id for p in profiles]
    changes = (
        last_changes(db, ids, ["role.create", "role.update"]) if districts(user) is None else {}
    )
    companies = {}
    if "accounts.manage" in own and ids:
        stmt = accounts_scope(
            select(User.role_profile_id, Operator.id, Operator.name)
            .select_from(User)
            .join(Operator, Operator.id == User.operator_id)
            .where(User.role_profile_id.in_(ids))
            .distinct()
            .order_by(Operator.id),
            user,
        )
        for pid, oid, name in db.execute(stmt):
            companies.setdefault(pid, {})[oid] = name
    return {
        "catalog": [{"code": k, "name": v} for k, v in LABELS.items() if k in own],
        "base_roles": {k: sorted(v.intersection(own)) for k, v in BASE.items()},
        "items": [
            {
                **profile_output(p),
                **changes.get(p.id, {}),
                "linked_companies": companies.get(p.id, {}),
            }
            for p in profiles
        ],
    }


@router.post("/api/v1/roles", status_code=201, response_model=RoleProfileResponse)
def create_profile(body: ProfileInput, user: Actor, db: DB):
    demo_only()
    mutation_admin(user, db, "roles.manage")
    validate_grant(db, user, body.base_role, body.permissions)
    if not body.name.strip():
        raise HTTPException(422, "请填写角色名称")
    p = RoleProfile(
        name=body.name.strip(), base_role=body.base_role, permissions=sorted(set(body.permissions))
    )
    db.add(p)
    try:
        db.flush()
        audit(db, user, "role.create", p.id, None, profile_output(p))
        result = RoleProfileResponse.model_validate(profile_output(p))
        db.commit()
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(409, "角色名称已存在") from e
    return result


@router.patch("/api/v1/roles/{profile_id}", response_model=RoleProfileResponse)
def edit_profile(profile_id: int, body: ProfileEdit, user: Actor, db: DB):
    demo_only()
    mutation_admin(user, db, "roles.manage")
    p = db.scalar(select(RoleProfile).where(RoleProfile.id == profile_id).with_for_update())
    if not p:
        raise HTTPException(404, "角色不存在")
    if p.id == user.role_profile_id:
        raise HTTPException(403, "不能修改自身当前使用的角色")
    if not set(p.permissions).issubset(permissions(db, user)):
        raise HTTPException(403, "不能维护超出自身权限的角色")
    if p.version != body.version:
        raise HTTPException(409, "角色已更新，请刷新")
    if p.base_role != body.base_role:
        raise HTTPException(422, "已建立角色不能改变基础身份")
    if not body.name.strip():
        raise HTTPException(422, "请填写角色名称")
    validate_grant(db, user, body.base_role, body.permissions)
    before = profile_output(p)
    p.name = body.name.strip()
    p.permissions = sorted(set(body.permissions))
    p.version += 1
    revoke_users(db, select(User.id).where(User.role_profile_id == p.id))
    audit(db, user, "role.update", p.id, before, profile_output(p))
    result = RoleProfileResponse.model_validate(profile_output(p))
    try:
        db.commit()
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(409, "角色名称已存在") from e
    return result


@router.delete("/api/v1/roles/{profile_id}", response_model=OkResponse)
def delete_profile(profile_id: int, user: Actor, db: DB, version: int = Query(ge=1, le=2147483647)):
    """Prototype nvGX7ms6t 删除: only a role no account uses; history stays in the audit log."""
    demo_only()
    mutation_admin(user, db, "roles.manage")
    p = db.scalar(select(RoleProfile).where(RoleProfile.id == profile_id).with_for_update())
    if not p:
        raise HTTPException(404, "角色不存在")
    if p.id == user.role_profile_id:
        raise HTTPException(403, "不能删除自身当前使用的角色")
    if not set(p.permissions).issubset(permissions(db, user)):
        raise HTTPException(403, "不能维护超出自身权限的角色")
    if p.version != version:
        raise HTTPException(409, "角色已更新，请刷新")
    if db.scalar(select(User.id).where(User.role_profile_id == p.id).limit(1)):
        raise HTTPException(409, "该角色仍关联账号，请先调整这些账号的角色")
    audit(db, user, "role.delete", p.id, profile_output(p), None)
    db.delete(p)
    db.commit()
    return {"ok": True}


def account_output(db, u):
    return {
        "id": u.id,
        "username": u.username,
        "role": u.role,
        "operator_id": u.operator_id,
        "enabled": u.enabled,
        "must_change_password": u.must_change_password,
        "role_profile_id": u.role_profile_id,
        "version": u.version,
        "allowed_districts": u.allowed_districts,
        "permissions": sorted(permissions(db, u)),
    }


class AccountFilters(BaseModel):
    q: Annotated[str, Query(max_length=100)] = ""
    role: Role | None = None
    enabled: bool | None = None
    role_profile_id: Annotated[int | None, Query(ge=1, le=2147483647)] = None
    operator_id: Annotated[int | None, Query(ge=1, le=2147483647)] = None
    display_name: Annotated[str, Query(max_length=100)] = ""
    phone: Annotated[str, Query(pattern=r"^([0-9]{11})?$")] = ""
    review_state: Literal["", "approved", "no_record"] = ""


AccountsFilter = Annotated[AccountFilters, Depends()]


def account_statement(user, filters: AccountFilters):
    admin(user)
    staff = aliased(StaffApplication)
    staff_id = (
        select(func.max(staff.id))
        .where(staff.user_id == User.id, staff.status == "approved")
        .correlate(User)
        .scalar_subquery()
    )
    registration = aliased(Registration)
    registration_id = (
        select(func.max(registration.id))
        .where(registration.user_id == User.id, registration.status == "approved")
        .correlate(User)
        .scalar_subquery()
    )
    name_value = func.coalesce(
        StaffApplication.applicant_name, Registration.contacts[0]["name"].as_string()
    )
    phone_value = func.coalesce(
        VerifiedPhone.phone,
        StaffApplication.contact_phone,
        Registration.contacts[0]["phone"].as_string(),
    )
    reviewed = func.coalesce(StaffApplication.id, Registration.id).is_not(None)
    stmt = accounts_scope(
        select(User, name_value, phone_value, reviewed)
        .select_from(User)
        .join_from(User, StaffApplication, StaffApplication.id == staff_id, isouter=True)
        .join_from(User, Registration, Registration.id == registration_id, isouter=True)
        .join_from(User, VerifiedPhone, VerifiedPhone.user_id == User.id, isouter=True),
        user,
    )
    if filters.display_name.strip():
        stmt = stmt.where(name_value.icontains(filters.display_name.strip(), autoescape=True))
    if filters.phone:
        stmt = stmt.where(phone_value == filters.phone)
    if filters.review_state:
        stmt = stmt.where(reviewed if filters.review_state == "approved" else ~reviewed)
    if filters.q.strip():
        stmt = stmt.where(User.username.icontains(filters.q.strip(), autoescape=True))
    for column, value in (
        (User.role, filters.role),
        (User.enabled, filters.enabled),
        (User.role_profile_id, filters.role_profile_id),
        (User.operator_id, filters.operator_id),
    ):
        if value is not None:
            stmt = stmt.where(column == value)
    return stmt


@router.get("/api/v1/accounts", response_model=ManagedAccountList)
def accounts(
    user: SnapshotActor,
    db: SnapshotDB,
    filters: AccountsFilter,
    page: int = Query(1, ge=1, le=2147483647),
):
    stmt = account_statement(user, filters)
    rows = db.execute(stmt.order_by(User.id).offset((page - 1) * 20).limit(20)).all()
    changes = last_changes(db, [u.id for u, _, _, _ in rows], ["account.create", "account.update"])
    return {
        "items": [
            {
                **account_output(db, u),
                "display_name": name,
                "masked_phone": sms.mask(number) if number else None,
                "review_state": "approved" if has_review else "no_record",
                **changes.get(u.id, {}),
            }
            for u, name, number, has_review in rows
        ],
        "total": db.scalar(select(func.count()).select_from(stmt.subquery())),
    }


@router.get(
    "/api/v1/accounts/export",
    response_class=Response,
    responses={200: {"content": {"text/csv": {"schema": {"type": "string", "format": "binary"}}}}},
)
def export_accounts(user: SnapshotActor, db: SnapshotDB, filters: AccountsFilter):
    stmt = account_statement(user, filters)
    rows = db.execute(stmt.order_by(User.id).limit(10001)).all()
    if len(rows) > 10000:
        raise HTTPException(422, "账号超过10000条，请缩小查询范围")
    changes = last_changes(db, [u.id for u, _, _, _ in rows], ["account.create", "account.update"])
    role_names = {"regulator": "监管", "association": "协会", "operator": "运营商"}
    own_grants = permissions(db, user)
    company_names = dict(
        db.execute(
            select(Operator.id, Operator.name).where(
                Operator.id.in_({u.operator_id for u, _, _, _ in rows})
            )
        ).all()
    )
    profiles = {
        p.id: p.name
        for p in db.scalars(
            select(RoleProfile).where(
                RoleProfile.id.in_({u.role_profile_id for u, _, _, _ in rows})
            )
        )
        if set(p.permissions).issubset(own_grants)
    }
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    writer.writerow(
        [
            "账号",
            "姓名",
            "手机号",
            "账号类型",
            "归属企业",
            "关联角色",
            "审核状态",
            "修改时间（带时区）",
            "修改人",
            "状态",
        ]
    )
    for u, name, number, reviewed in rows:
        change = changes.get(u.id, {})
        writer.writerow(
            [
                csv_cell(value)
                for value in (
                    u.username,
                    name,
                    sms.mask(number) if number else None,
                    role_names[u.role],
                    company_names.get(u.operator_id),
                    profiles.get(u.role_profile_id, "受限角色")
                    if u.role_profile_id
                    else "基础身份默认",
                    "审核通过" if reviewed else "无审核记录",
                    change.get("modified_at"),
                    change.get("modified_by"),
                    "启用" if u.enabled else "停用",
                )
            ]
        )
    db.add(Audit(user_id=user.id, action="account.export", detail={"rows": len(rows)}))
    db.commit()
    return csv_response(buffer.getvalue(), "ronghub-accounts.csv")


@router.get("/api/v1/accounts/options", response_model=RoleOptionsResponse)
def account_options(user: SnapshotActor, db: SnapshotDB):
    admin(user)
    own = permissions(db, user)
    return {
        "items": [
            profile_output(p)
            for p in db.scalars(select(RoleProfile).order_by(RoleProfile.id))
            if set(p.permissions).issubset(own)
        ]
    }


@router.post("/api/v1/accounts", status_code=201, response_model=ManagedAccountResponse)
def create_account(body: AccountInput, user: Actor, db: DB):
    demo_only()
    mutation_admin(user, db, "accounts.manage")
    p = db.scalar(
        select(RoleProfile).where(RoleProfile.id == body.role_profile_id).with_for_update()
    )
    if not p:
        raise HTTPException(422, "请选择可配置角色")
    validate_grant(db, user, p.base_role, p.permissions)
    validate_delegation(user, body.allowed_districts)
    if p.base_role == "operator":
        op = (
            db.scalar(company_scope(select(Operator), user).where(Operator.id == body.operator_id))
            if body.operator_id
            else None
        )
        if not op or not op.enabled:
            raise HTTPException(422, "运营商账号需关联启用企业")
    elif body.operator_id is not None:
        raise HTTPException(422, "非运营商账号不能关联企业")
    staff.lock_username(db, body.username)
    if staff.username_reserved(db, body.username):
        raise HTTPException(409, "该账号已由待审核的工作人员申请占用")
    u = User(
        username=body.username,
        password_hash=passwords.hash(body.password),
        must_change_password=True,
        role=p.base_role,
        operator_id=body.operator_id,
        role_profile_id=p.id,
        allowed_districts=body.allowed_districts,
    )
    db.add(u)
    try:
        db.flush()
        audit(db, user, "account.create", u.id, None, account_output(db, u))
        result = ManagedAccountResponse.model_validate(account_output(db, u))
        db.commit()
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(409, "账号已存在") from e
    return result


@router.patch("/api/v1/accounts/{user_id}", response_model=ManagedAccountResponse)
def edit_account(user_id: int, body: AccountEdit, user: Actor, db: DB):
    demo_only()
    mutation_admin(user, db, "accounts.manage")
    if user_id == user.id:
        raise HTTPException(403, "不能变更自身角色或启停自身账号")
    u = db.scalar(accounts_scope(select(User), user).where(User.id == user_id).with_for_update())
    if not u:
        raise HTTPException(404, "账号不存在")
    if u.version != body.version:
        raise HTTPException(409, "账号版本已更新")
    if not permissions(db, u).issubset(permissions(db, user)):
        raise HTTPException(403, "不能维护权限高于自身的账号")
    p = db.scalar(
        select(RoleProfile).where(RoleProfile.id == body.role_profile_id).with_for_update()
    )
    if not p or p.base_role != u.role:
        raise HTTPException(422, "授权角色必须匹配账号基础身份")
    validate_grant(db, user, p.base_role, p.permissions)
    if not body.reason.strip():
        raise HTTPException(422, "请填写变更依据")
    target_scope = (
        body.allowed_districts if "allowed_districts" in body.model_fields_set else districts(u)
    )
    validate_delegation(user, target_scope)
    before = account_output(db, u)
    u.allowed_districts = target_scope
    u.role_profile_id = p.id
    u.enabled = body.enabled
    u.version += 1
    revoke_users(db, [u.id])
    audit(
        db,
        user,
        "account.update",
        u.id,
        before,
        {**account_output(db, u), "reason": body.reason.strip()},
    )
    result = ManagedAccountResponse.model_validate(account_output(db, u))
    db.commit()
    return result


@router.delete("/api/v1/accounts/{user_id}", response_model=OkResponse)
def delete_account(
    user_id: int, request: Request, user: Actor, db: DB, version: int = Query(ge=1, le=2147483647)
):
    demo_only()
    mutation_admin(user, db, "accounts.manage")
    session_active(db, request, user)
    if user_id == user.id:
        raise HTTPException(403, "不能删除当前登录账号")
    target = db.scalar(
        accounts_scope(select(User), user).where(User.id == user_id).with_for_update()
    )
    if target is None:
        raise HTTPException(404, "账号不存在")
    if target.version != version:
        raise HTTPException(409, "账号版本已更新，请刷新")
    if not permissions(db, target).issubset(permissions(db, user)):
        raise HTTPException(403, "不能维护权限高于自身的账号")
    before = account_output(db, target)
    target.enabled = False
    target.deleted_at = datetime.now(UTC)
    target.role_profile_id = None
    target.version += 1
    revoke_users(db, [target.id])
    audit(db, user, "account.delete", target.id, before, None)
    db.commit()
    return {"ok": True}
