"""Operator registration per prototype HfCrDIMuhD and review per yjngJl3g-/fPUpVY2BW."""

import csv
import io
import secrets

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.config import settings
from app.db import SessionLocal
from app.enrollment_contracts import RegistrationReviewResult
from app.main import app
from app.models import (
    Audit,
    LoginSession,
    Operator,
    Registration,
    RegistrationAction,
    RegistrationAttachment,
    RoleProfile,
    User,
)

PDF = b"%PDF-1.4\nregistration"


def credit_code():
    return "91" + secrets.token_hex(8).upper()


def phone():
    return "139" + str(secrets.randbelow(10**8)).zfill(8)


@pytest.fixture()
def registrations(staff, tmp_path, monkeypatch):
    """Applicant/reviewer clients and cleanup of every registration they create."""
    monkeypatch.setattr(settings, "storage_path", str(tmp_path))
    codes, phones = [], []
    applicant = TestClient(app, client=("operator-register-" + secrets.token_hex(6), 1))
    reviewer = TestClient(app, client=("operator-review-" + secrets.token_hex(6), 1))
    auth = reviewer.post("/api/v1/auth/login", json={"username": staff[0][0], "password": staff[1]})
    assert auth.status_code == 200

    def submit(code=None, contact=None, files=None, **overrides):
        code = code or credit_code()
        contact = contact or phone()
        codes.append(code)
        phones.append(contact)
        issued = applicant.get("/api/v1/auth/captcha")
        assert issued.status_code == 200
        data = {
            "company_name": "注册企业-" + code[-8:],
            "credit_code": code,
            "district": "鼓楼区",
            "registration_address": "福州市鼓楼区测试路1号",
            "contact_name": "测试联系人",
            "contact_phone": contact,
            "captcha_id": issued.json()["captcha_id"],
            "captcha_answer": "ABCDE",
            **overrides,
        }
        if files is None:
            files = [
                ("business_license", ("营业执照.pdf", PDF, "application/pdf")),
                ("other_materials", ("补充材料.pdf", PDF, "application/pdf")),
            ]
        return applicant.post("/api/v1/auth/operator-registration", data=data, files=files)

    def review(rid, action, comment="", **extra):
        current = reviewer.get(f"/api/v1/registrations/{rid}").json()
        return reviewer.post(
            f"/api/v1/registrations/{rid}/review",
            headers={"x-csrf-token": auth.json()["csrf_token"]},
            json={"version": current["version"], "action": action, "comment": comment, **extra},
        )

    yield {"applicant": applicant, "reviewer": reviewer, "submit": submit, "review": review}
    applicant.close()
    reviewer.close()
    with SessionLocal.begin() as db:
        rows = list(db.scalars(select(Registration).where(Registration.credit_code.in_(codes))))
        rids = [r.id for r in rows]
        users = [r.user_id for r in rows if r.user_id]
        users += list(db.scalars(select(User.id).where(User.username.in_(phones))))
        companies = [r.operator_id for r in rows if r.operator_id]
        db.execute(
            delete(RegistrationAttachment).where(RegistrationAttachment.registration_id.in_(rids))
        )
        db.execute(delete(RegistrationAction).where(RegistrationAction.registration_id.in_(rids)))
        db.execute(
            delete(Audit).where(Audit.action.like("registration.%"), Audit.object_id.in_(rids))
        )
        db.execute(delete(Registration).where(Registration.id.in_(rids)))
        db.execute(delete(LoginSession).where(LoginSession.user_id.in_(users)))
        db.execute(delete(Audit).where(Audit.user_id.in_(users)))
        db.execute(delete(User).where(User.id.in_(users)))
        db.execute(delete(Operator).where(Operator.id.in_(companies)))


def test_single_submission_creates_pending_application_without_account(registrations):
    options = registrations["applicant"].get("/api/v1/auth/operator-registration/options").json()
    assert options["enabled"] and "鼓楼区" in options["districts"]
    assert options["max_file_bytes"] == 10 * 1024 * 1024
    contact = phone()
    response = registrations["submit"](contact=contact)
    assert response.status_code == 201, response.text
    receipt = response.json()
    assert receipt["status"] == "submitted"
    assert receipt["contact_phone_masked"] == contact[:3] + "****" + contact[-4:]
    with SessionLocal() as db:
        r = db.get(Registration, receipt["id"])
        assert (r.status, r.username, r.password_hash, r.district) == (
            "submitted",
            contact,
            None,
            "鼓楼区",
        )
        assert db.scalar(select(User.id).where(User.username == contact)) is None
        kinds = sorted(
            a.kind
            for a in db.scalars(
                select(RegistrationAttachment).where(RegistrationAttachment.registration_id == r.id)
            )
        )
        assert kinds == ["business_license", "other"]


@pytest.mark.parametrize(
    "overrides, files, status",
    [
        ({"district": "北京市"}, None, 422),
        ({"contact_phone": "12345"}, None, 422),
        ({"credit_code": "short"}, None, 422),
        ({}, [], 422),
        # Business flow G0zd1u27A requires the business licence; other materials alone fail.
        ({}, [("other_materials", ("补充材料.pdf", PDF, "application/pdf"))], 422),
        (
            {},
            [("business_license", ("大.pdf", PDF + b"0" * (10 * 1024 * 1024), "application/pdf"))],
            413,
        ),
    ],
)
def test_submission_validation(registrations, overrides, files, status):
    assert registrations["submit"](files=files, **overrides).status_code == status


def test_six_megabyte_licence_is_accepted(registrations):
    large = [("business_license", ("执照.pdf", PDF + b"0" * (6 * 1024 * 1024), "application/pdf"))]
    assert registrations["submit"](files=large).status_code == 201


def test_credit_code_and_phone_rules(registrations):
    code, contact = credit_code(), phone()
    assert registrations["submit"](code=code, contact=contact).status_code == 201
    again = registrations["submit"](code=code)
    assert again.status_code == 409 and again.json()["detail"] == "当前已有申请，等待审核"
    lookup = registrations["applicant"].get(
        "/api/v1/auth/operator-registration/lookup", params={"credit_code": code.lower()}
    )
    assert lookup.json() == {
        "state": "pending",
        "message": "当前已有申请，等待审核",
        "prefill": None,
    }
    taken = registrations["submit"](contact=contact)
    assert taken.status_code == 409 and taken.json()["detail"] == "该手机号已存在，请更换"
    fresh = registrations["applicant"].get(
        "/api/v1/auth/operator-registration/lookup", params={"credit_code": credit_code()}
    )
    assert fresh.json()["state"] == "new"


def test_rejection_prefills_enterprise_facts_and_resubmission_keeps_history(registrations):
    code = credit_code()
    rid = registrations["submit"](code=code, registration_address="旧地址").json()["id"]
    assert registrations["review"](rid, "reject").status_code == 422
    rejected = registrations["review"](rid, "reject", "营业执照不清晰")
    assert rejected.status_code == 200
    assert rejected.json()["status"] == "rejected"
    assert rejected.json()["sms_status"] == "demo_not_sent"
    assert rejected.json()["initial_password"] is None
    lookup = (
        registrations["applicant"]
        .get("/api/v1/auth/operator-registration/lookup", params={"credit_code": code})
        .json()
    )
    assert lookup["state"] == "rejected"
    assert lookup["prefill"] == {
        "company_name": "注册企业-" + code[-8:],
        "district": "鼓楼区",
        "registration_address": "旧地址",
    }
    assert "139" not in str(lookup)  # contact details are never prefilled
    resubmitted = registrations["submit"](
        code=code,
        registration_address="新地址",
        files=[("business_license", ("新执照.pdf", PDF, "application/pdf"))],
    )
    assert resubmitted.status_code == 201 and resubmitted.json()["id"] == rid
    detail = registrations["reviewer"].get(f"/api/v1/registrations/{rid}").json()
    assert detail["status"] == "submitted" and detail["registration_address"] == "新地址"
    assert [m["filename"] for m in detail["attachments"]] == ["新执照.pdf"]
    assert [h["action"] for h in detail["history"]] == ["submit", "reject", "resubmit"]


def test_approval_issues_phone_account_with_forced_password_change(registrations):
    code, contact = credit_code(), phone()
    rid = registrations["submit"](code=code, contact=contact).json()["id"]
    pending = registrations["reviewer"].get("/api/v1/companies", params={"state": "pending"})
    item = next(
        i for i in pending.json()["items"] if i["kind"] == "registration" and i["id"] == rid
    )
    exported = registrations["reviewer"].get(
        "/api/v1/companies/export", params={"state": "pending", "credit_code": code}
    )
    rows = list(csv.DictReader(io.StringIO(exported.content.decode("utf-8-sig"))))
    assert len(rows) == 1
    assert rows[0]["企业名称"] == item["name"]
    assert rows[0]["企业状态"] == "待审核"
    assert rows[0]["统一社会信用代码"] == code
    approved = registrations["review"](rid, "approve")
    assert approved.status_code == 200, approved.text
    result = approved.json()
    assert result["status"] == "approved" and result["sms_status"] == "demo_not_sent"
    initial = result["initial_password"]
    assert initial and len(initial) >= 12
    with SessionLocal() as db:
        user = db.get(User, result["user_id"])
        assert (user.username, user.role, user.must_change_password, user.role_profile_id) == (
            contact,
            "operator",
            True,
            None,
        )
        assert initial not in str(
            db.scalar(
                select(Audit.detail).where(
                    Audit.action == "registration.approve", Audit.object_id == rid
                )
            )
        )
    with TestClient(app, client=("operator-first-login-" + secrets.token_hex(6), 1)) as owner:
        login = owner.post("/api/v1/auth/login", json={"username": contact, "password": initial})
        assert login.status_code == 200
        assert owner.get("/api/v1/auth/me").json()["must_change_password"] is True
    again = registrations["submit"](code=code)
    assert again.status_code == 409 and again.json()["detail"] == "当前企业已注册账号，请前往登录"
    listed = registrations["reviewer"].get("/api/v1/companies", params={"state": "approved"})
    company = next(i for i in listed.json()["items"] if i["id"] == result["operator_id"])
    assert company["kind"] == "company" and company["admin_username"] == contact
    # The prototype status filter is a multi-select.
    pending_code = credit_code()
    pending_id = registrations["submit"](code=pending_code).json()["id"]
    both = registrations["reviewer"].get("/api/v1/companies", params={"state": "pending,approved"})
    assert both.status_code == 200, both.text
    assert all(i["state"] in {"pending", "approved"} for i in both.json()["items"])
    reviewer = registrations["reviewer"]
    params = {"state": "pending,disabled", "credit_code": pending_code}
    exact = reviewer.get("/api/v1/companies", params=params).json()
    assert [(i["kind"], i["id"]) for i in exact["items"]] == [("registration", pending_id)]
    invalid = reviewer.get("/api/v1/companies", params={"state": "pending,x"})
    assert invalid.status_code == 422
    filters = {"display_name": "测试联系人", "phone": contact, "review_state": "approved"}
    accounts = registrations["reviewer"].get("/api/v1/accounts", params=filters)
    assert accounts.status_code == 200, accounts.text
    assert accounts.json()["total"] == 1
    item = accounts.json()["items"][0]
    assert item["id"] == result["user_id"] and item["review_state"] == "approved"
    assert item["masked_phone"] == contact[:3] + "****" + contact[-4:]
    export = registrations["reviewer"].get("/api/v1/accounts/export", params=filters)
    assert export.status_code == 200, export.text
    exported_accounts = list(csv.DictReader(io.StringIO(export.content.decode("utf-8-sig"))))
    assert len(exported_accounts) == 1
    assert exported_accounts[0]["姓名"] == "测试联系人"
    assert exported_accounts[0]["手机号"] == item["masked_phone"]


def test_registration_default_role_requires_grant_authority(registrations, staff):
    rid = registrations["submit"]().json()["id"]
    with SessionLocal.begin() as db:
        reviewer = db.scalar(select(User).where(User.username == staff[0][0]))
        limited = RoleProfile(
            name="review-only-" + secrets.token_hex(6),
            base_role="regulator",
            permissions=["stations.read", "registrations.read", "registrations.review"],
        )
        db.add(limited)
        db.flush()
        reviewer.role_profile_id = limited.id
        reviewer_id, profile_id = reviewer.id, limited.id
    try:
        options = registrations["reviewer"].get("/api/v1/registrations/options")
        assert options.status_code == 200
        assert options.json()["default_role_allowed"] is False
        assert registrations["review"](rid, "approve").status_code == 403
        assert (
            registrations["reviewer"].get(f"/api/v1/registrations/{rid}").json()["status"]
            == "submitted"
        )
    finally:
        with SessionLocal.begin() as db:
            db.get(User, reviewer_id).role_profile_id = None
            db.flush()
            db.delete(db.get(RoleProfile, profile_id))


def test_approval_rolls_back_when_phone_was_taken_meanwhile(registrations, accounts):
    contact = phone()
    rid = registrations["submit"](contact=contact).json()["id"]
    with SessionLocal.begin() as db:
        owner = db.scalar(select(User).where(User.username == accounts[0][0]))
        db.add(
            User(
                username=contact,
                password_hash=owner.password_hash,
                role="operator",
                operator_id=owner.operator_id,
            )
        )
    conflict = registrations["review"](rid, "approve")
    assert conflict.status_code == 409
    with SessionLocal() as db:
        r = db.get(Registration, rid)
        assert (r.status, r.operator_id, r.user_id) == ("submitted", None, None)
        assert db.scalar(select(Operator.id).where(Operator.credit_code == r.credit_code)) is None


def test_review_projection_failure_creates_no_company_or_account(registrations, monkeypatch):
    rid = registrations["submit"]().json()["id"]

    def fail(*args, **kwargs):
        raise RuntimeError("projection failed before commit")

    monkeypatch.setattr(RegistrationReviewResult, "model_validate", fail)
    with pytest.raises(RuntimeError):
        registrations["review"](rid, "approve")
    with SessionLocal() as db:
        r = db.get(Registration, rid)
        assert (r.status, r.operator_id, r.user_id) == ("submitted", None, None)
