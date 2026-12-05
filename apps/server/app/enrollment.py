"""Operator self-registration per prototype HfCrDIMuhD.

Applicants submit once without an account. The regulator's approval issues the account:
the contact phone becomes the username and a temporary password is sent by SMS.
"""

from fastapi import HTTPException
from sqlalchemy import func, select

from app.config import settings
from app.models import (
    Operator,
    Registration,
    RegistrationAction,
    RegistrationAttachment,
    User,
    VerifiedPhone,
)

# Fuzhou administrative divisions (prototype: "所属区域", city fixed to 福州市).
DISTRICTS = [
    "鼓楼区", "台江区", "仓山区", "马尾区", "晋安区", "长乐区", "福清市",
    "闽侯县", "连江县", "罗源县", "闽清县", "永泰县", "平潭县",
]
MAX_FILES = 10
MAX_FILE_BYTES = 10 * 1024 * 1024  # prototype: 单个 ≤ 10MB


def demo_only():
    if not settings.demo_mode:
        raise HTTPException(409, "注册及材料审核规则暂限演示环境")


def lookup(db, credit_code, lock=False):
    """Prototype rule: check the credit code before accepting a submission."""
    stmt = select(Registration).where(Registration.credit_code == credit_code)
    if lock:
        stmt = stmt.with_for_update()
    registration = db.scalar(stmt)
    company = db.scalar(select(Operator.id).where(Operator.credit_code == credit_code))
    if company or (registration and registration.status == "approved"):
        return "registered", registration
    if registration and registration.status == "submitted":
        return "pending", registration
    if registration and registration.status == "rejected":
        return "rejected", registration
    return "new", registration


STATE_MESSAGES = {
    "registered": "当前企业已注册账号，请前往登录",
    "pending": "当前已有申请，等待审核",
}


def phone_taken(db, phone, own_registration_id=None):
    """Prototype rule: the contact phone must be unique (it becomes the login account)."""
    if db.scalar(select(User.id).where(User.username == phone)):
        return True
    if db.scalar(select(VerifiedPhone.user_id).where(VerifiedPhone.phone == phone)):
        return True
    other = db.scalar(select(Registration.id).where(Registration.username == phone))
    return other is not None and other != own_registration_id


def output(r):
    contact = (r.contacts or [{}])[0]
    return {
        "id": r.id,
        "username": r.username,
        "company_name": r.company_name,
        "credit_code": r.credit_code,
        "district": r.district,
        "registration_address": r.registration_address,
        "contacts": r.contacts,
        "contact_name": contact.get("name", ""),
        "contact_phone": contact.get("phone", ""),
        "status": r.status,
        "version": r.version,
        "operator_id": r.operator_id,
        "user_id": r.user_id,
        "created_at": r.created_at.isoformat(),
        "is_demo": r.is_demo,
    }


def latest_materials(registration_id):
    """Materials of the most recent submission; earlier ones stay for the record only."""
    latest = (
        select(func.max(RegistrationAttachment.submitted_version))
        .where(RegistrationAttachment.registration_id == registration_id)
        .scalar_subquery()
    )
    return (
        select(RegistrationAttachment)
        .where(
            RegistrationAttachment.registration_id == registration_id,
            RegistrationAttachment.submitted_version == latest,
        )
        .order_by(RegistrationAttachment.id)
    )


def record(db, r, action, comment="", actor_id=None):
    db.flush()
    snapshot = output(r)
    snapshot["materials"] = [
        {"id": a.id, "sha256": a.sha256, "filename": a.filename, "kind": a.kind}
        for a in db.scalars(latest_materials(r.id))
    ]
    db.add(
        RegistrationAction(
            registration_id=r.id,
            actor_id=actor_id,
            action=action,
            comment=comment,
            snapshot=snapshot,
        )
    )
