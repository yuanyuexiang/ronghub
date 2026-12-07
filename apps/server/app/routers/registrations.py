import secrets
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app import enrollment, sms
from app import staff_applications as staff
from app.authorization import BASE, permissions, require
from app.config import settings
from app.dependencies import DB, Actor, SnapshotActor, passwords
from app.enrollment_contracts import (
    RegistrationDetail,
    RegistrationOptions,
    RegistrationPage,
    RegistrationReviewResult,
)
from app.material_contracts import binary_responses
from app.models import (
    Audit,
    Operator,
    Registration,
    RegistrationAction,
    RegistrationAttachment,
    RoleProfile,
    User,
)
from app.reporting import SnapshotDB
from app.routers.accounts import mutation_admin, validate_grant
from app.routers.attachments import metadata

router = APIRouter(prefix="/api/v1/registrations", tags=["registrations"])


class ReviewInput(BaseModel):
    version: int = Field(ge=1)
    action: Literal["approve", "reject"]
    # Prototype yjngJl3g-: 审核结果 + optional 备注; a rejection needs the reason for the SMS.
    comment: str = Field(default="", max_length=2000)
    # Optional: without a profile the account gets the operator base permissions.
    role_profile_id: int | None = None
    role_profile_version: int | None = Field(default=None, ge=1)


def regulator(user):
    if user.role != "regulator":
        raise HTTPException(403, "仅监管人员可审核企业注册")


@router.get("", response_model=RegistrationPage)
def listing(
    user: SnapshotActor,
    db: SnapshotDB,
    response: Response,
    page: int = Query(1, ge=1, le=2147483647),
    q: str = Query("", max_length=150),
):
    regulator(user)
    response.headers["Cache-Control"] = "no-store"
    stmt = select(Registration).where(Registration.status != "draft")
    if q:
        stmt = stmt.where(Registration.company_name.icontains(q, autoescape=True))
    return {
        "items": [
            enrollment.output(r)
            for r in db.scalars(
                stmt.order_by(Registration.id.desc()).offset((page - 1) * 20).limit(20)
            )
        ],
        "total": db.scalar(select(func.count()).select_from(stmt.subquery())),
    }


@router.get("/options", response_model=RegistrationOptions)
def options(user: SnapshotActor, db: SnapshotDB, response: Response):
    response.headers["Cache-Control"] = "no-store"
    regulator(user)
    require(db, user, "registrations.review")
    own = permissions(db, user)
    return {
        "default_role_allowed": BASE["operator"].issubset(own),
        "items": [
            {"id": p.id, "name": p.name, "version": p.version}
            for p in db.scalars(
                select(RoleProfile)
                .where(RoleProfile.base_role == "operator")
                .order_by(RoleProfile.id)
            )
            if set(p.permissions).issubset(own)
        ],
    }


@router.get("/{registration_id}", response_model=RegistrationDetail)
def detail(registration_id: int, user: SnapshotActor, db: SnapshotDB, response: Response):
    response.headers["Cache-Control"] = "no-store"
    regulator(user)
    r = db.get(Registration, registration_id)
    if not r or r.status == "draft":
        raise HTTPException(404, "注册申请不存在")
    return {
        **enrollment.output(r),
        "history": [
            {"action": a.action, "comment": a.comment, "created_at": a.created_at.isoformat()}
            for a in db.scalars(
                select(RegistrationAction)
                .where(RegistrationAction.registration_id == r.id)
                .order_by(RegistrationAction.id)
            )
        ],
        "attachments": [metadata(a) for a in db.scalars(enrollment.latest_materials(r.id))],
    }


@router.post("/{registration_id}/review", response_model=RegistrationReviewResult)
def review(registration_id: int, body: ReviewInput, user: Actor, db: DB, response: Response):
    enrollment.demo_only()
    mutation_admin(user, db, "registrations.review")
    r = db.scalar(select(Registration).where(Registration.id == registration_id).with_for_update())
    if not r:
        raise HTTPException(404, "注册申请不存在")
    if r.version != body.version or r.status != "submitted":
        raise HTTPException(409, "申请已变化或不在待审核状态")
    comment = body.comment.strip()
    if body.action == "reject" and not comment:
        raise HTTPException(422, "驳回时请填写原因，原因将短信通知联系人")
    granted = None
    initial_password = None
    phone = (r.contacts or [{}])[0].get("phone", "")
    if body.action == "approve":
        p = None
        if body.role_profile_id is not None:
            p = db.scalar(
                select(RoleProfile).where(RoleProfile.id == body.role_profile_id).with_for_update()
            )
            if not p or p.base_role != "operator":
                raise HTTPException(422, "所选权限角色不是企业账号角色")
            if body.role_profile_version is None:
                raise HTTPException(422, "请明确所选权限角色版本")
            if body.role_profile_version != p.version:
                raise HTTPException(409, "所选权限角色已更新，请刷新后再审核")
            validate_grant(db, user, p.base_role, p.permissions)
            granted = {"profile_id": p.id, "version": p.version, "permissions": p.permissions}
        else:
            if not BASE["operator"].issubset(permissions(db, user)):
                raise HTTPException(403, "当前岗位无权下发默认运营商权限，请选择可下发角色")
            granted = {"profile_id": None, "permissions": sorted(BASE["operator"])}
        if enrollment.phone_taken(db, r.username, r.id):
            raise HTTPException(409, "联系人手机号已被其他账号使用，请驳回并请企业更换手机号")
        staff.lock_username(db, r.username)
        if staff.username_reserved(db, r.username):
            raise HTTPException(409, "该账号已由待审核的工作人员申请占用")
        initial_password = secrets.token_urlsafe(12)
        op = Operator(
            name=r.company_name,
            credit_code=r.credit_code,
            registration_address=r.registration_address,
            contacts=r.contacts,
        )
        db.add(op)
        try:
            db.flush()
            account = User(
                username=r.username,
                password_hash=passwords.hash(initial_password),
                must_change_password=True,
                role="operator",
                operator_id=op.id,
                role_profile_id=p.id if p else None,
            )
            db.add(account)
            db.flush()
        except IntegrityError as e:
            db.rollback()
            raise HTTPException(409, "企业或账号与已有记录冲突，请核实后处理") from e
        r.operator_id = op.id
        r.user_id = account.id
        r.status = "approved"
        sms_status = sms.notify(phone, "registration_approved")
    else:
        r.status = "rejected"
        sms_status = sms.notify(phone, "registration_rejected", reason=comment)
    r.version += 1
    enrollment.record(db, r, body.action, comment or "审核通过", user.id)
    db.add(
        Audit(
            user_id=user.id,
            action="registration." + body.action,
            object_id=r.id,
            detail={
                "version": r.version,
                "operator_id": r.operator_id,
                "user_id": r.user_id,
                "role_profile_id": body.role_profile_id,
                "grant_snapshot": granted,
                "sms_status": sms_status,
            },
        )
    )
    result = RegistrationReviewResult.model_validate(
        {
            **enrollment.output(r),
            "sms_status": sms_status,
            # No SMS leaves the demo adapter, so the approving regulator relays it once.
            "initial_password": initial_password if sms_status == "demo_not_sent" else None,
        }
    )
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get(
    "/{registration_id}/attachments/{material_id}/download",
    response_class=FileResponse,
    responses=binary_responses("application/pdf", "image/png", "image/jpeg"),
)
def download(registration_id: int, material_id: int, user: SnapshotActor, db: SnapshotDB):
    regulator(user)
    parent = db.get(Registration, registration_id)
    a = db.get(RegistrationAttachment, material_id)
    if not parent or parent.status == "draft" or not a or a.registration_id != registration_id:
        raise HTTPException(404, "材料不存在")
    path = Path(settings.storage_path).resolve() / a.storage_key
    if not path.is_file():
        raise HTTPException(404, "材料文件不可用")
    return FileResponse(
        path,
        filename=a.filename,
        media_type=a.content_type,
        headers={
            "Cache-Control": "no-store",
            "Content-Security-Policy": "sandbox",
            "X-Content-Type-Options": "nosniff",
        },
    )
