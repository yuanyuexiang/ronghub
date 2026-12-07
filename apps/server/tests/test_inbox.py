import secrets
from datetime import timedelta

from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.db import SessionLocal
from app.main import app
from app.models import (
    ApprovalAction,
    Article,
    ArticleAction,
    ArticleReply,
    Audit,
    LoginSession,
    NoticeDelivery,
    Registration,
    StaffApplication,
    StationApplication,
    User,
    now,
)


def login(username, password):
    client = TestClient(app, client=("inbox-" + secrets.token_hex(6), 1))
    response = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert response.status_code == 200, response.text
    return client, {"x-csrf-token": response.json()["csrf_token"]}


def entries(client, kind):
    response = client.get("/api/v1/inbox", params={"kind": kind})
    assert response.status_code == 200, response.text
    return response.json()


def test_inbox_notice_publication_reply_and_account_receipts(accounts, staff):
    names, password, _ = accounts
    (regulator, _), _ = staff
    suffix = secrets.token_hex(6)
    colleague_name = "inbox-colleague-" + suffix
    with SessionLocal.begin() as db:
        owner = db.scalar(select(User).where(User.username == names[0]))
        operator_id = owner.operator_id
        colleague = User(
            username=colleague_name,
            password_hash=owner.password_hash,
            role="operator",
            operator_id=operator_id,
        )
        db.add(colleague)
        db.flush()
        colleague_id = colleague.id
    admin, admin_headers = login(regulator, password)
    recipient, recipient_headers = login(names[0], password)
    colleague, _ = login(colleague_name, password)
    outsider, outsider_headers = login(names[1], password)
    article_ids = []

    def create(requires_reply):
        response = admin.post(
            "/api/v1/content",
            headers=admin_headers,
            json={
                "kind": "notice",
                "title": "inbox-" + suffix,
                "body": "请查阅通知内容",
                "audience": "operator",
                "recipient_ids": [operator_id],
                "requires_reply": requires_reply,
            },
        )
        assert response.status_code == 201, response.text
        article = response.json()
        article_ids.append(article["id"])
        return article

    def publish(article, stamp=None):
        response = admin.post(
            f"/api/v1/content/{article['id']}/actions",
            headers=admin_headers,
            json={
                "action": "publish",
                "version": article["version"],
                "published_at": stamp.isoformat() if stamp else None,
            },
        )
        assert response.status_code == 200, response.text
        return response.json()

    try:
        assert TestClient(app).get("/api/v1/inbox/count").status_code == 401
        information = create(False)
        required = create(True)
        scheduled = create(False)
        publish(information)
        required = publish(required)
        publish(scheduled, now() + timedelta(days=1))
        messages = entries(recipient, "messages")
        message = next(
            i
            for i in messages["items"]
            if i["record_id"] == information["id"] and i["target"] == "notice"
        )
        assert message["unread"]
        assert not any(
            i["target"] == "notice" and i["record_id"] == scheduled["id"] for i in messages["items"]
        )
        assert not any(i["key"] == message["key"] for i in entries(outsider, "messages")["items"])
        spoof = outsider.post(
            "/api/v1/inbox/read", headers=outsider_headers, json={"key": message["key"]}
        )
        assert spoof.json() == {"marked": 0}
        assert recipient.post("/api/v1/inbox/read", json={"key": message["key"]}).status_code == 403
        read = recipient.post(
            "/api/v1/inbox/read", headers=recipient_headers, json={"key": message["key"]}
        )
        assert read.json() == {"marked": 1}
        assert not next(
            i for i in entries(recipient, "messages")["items"] if i["key"] == message["key"]
        )["unread"]
        assert next(
            i for i in entries(colleague, "messages")["items"] if i["key"] == message["key"]
        )["unread"]

        key = f"notice:{required['id']}"
        for client in (recipient, colleague):
            assert any(i["key"] == key for i in entries(client, "tasks")["items"])
        all_read = recipient.post("/api/v1/inbox/read", headers=recipient_headers, json={})
        assert all_read.status_code == 200
        assert any(i["key"] == key for i in entries(recipient, "tasks")["items"])
        response = recipient.post(
            f"/api/v1/content/{required['id']}/replies",
            headers=recipient_headers,
            json={"body": "已完成核对"},
        )
        assert response.status_code == 201, response.text
        for client in (recipient, colleague):
            assert not any(i["key"] == key for i in entries(client, "tasks")["items"])
        assert any(
            i["target"] == "notice"
            and i["record_id"] == required["id"]
            and i["title"] == "收到企业通知回复"
            for i in entries(admin, "messages")["items"]
        )
        assert entries(recipient, "messages")["unread"] == 0
    finally:
        with SessionLocal.begin() as db:
            for model in (ArticleReply, ArticleAction, NoticeDelivery):
                db.execute(delete(model).where(model.article_id.in_(article_ids)))
            db.execute(delete(Article).where(Article.id.in_(article_ids)))
            db.execute(delete(LoginSession).where(LoginSession.user_id == colleague_id))
            db.execute(delete(Audit).where(Audit.user_id == colleague_id))
            db.execute(delete(User).where(User.id == colleague_id))


def test_inbox_projects_pending_reviews_by_capability_scope_and_business_state(accounts, staff):
    names, password, stations = accounts
    (regulator, association), _ = staff
    suffix = secrets.token_hex(5)
    with SessionLocal.begin() as db:
        owner = db.scalar(select(User).where(User.username == names[0]))
        reviewer = db.scalar(select(User).where(User.username == regulator))
        application = StationApplication(
            station_id=stations[0],
            operator_id=owner.operator_id,
            applicant_id=owner.id,
            kind="access",
            status="submitted",
            updated_at=now() + timedelta(days=1),
        )
        request = StaffApplication(
            username="inbox-" + suffix,
            requested_role="regulator",
            applicant_name="测试人员",
            contact_phone="1" + str(secrets.randbelow(10**10)).zfill(10),
            created_at=now() + timedelta(days=1),
        )
        registration = Registration(
            username="enrollment-" + suffix,
            company_name="测试企业-" + suffix,
            credit_code="HX" + suffix,
            contacts=[],
            status="submitted",
            created_at=now() + timedelta(days=1),
        )
        db.add_all([application, request, registration])
        db.flush()
        reviewer_id, app_id, staff_id, registration_id = (
            reviewer.id,
            application.id,
            request.id,
            registration.id,
        )
    admin, _ = login(regulator, password)
    association_client, _ = login(association, password)
    recipient, _ = login(names[0], password)
    outsider, _ = login(names[1], password)
    keys = {f"application:{app_id}", f"staff:{staff_id}", f"registration:{registration_id}"}
    try:
        assert keys <= {row["key"] for row in entries(admin, "tasks")["items"]}
        assert keys.isdisjoint(row["key"] for row in entries(association_client, "tasks")["items"])
        with SessionLocal.begin() as db:
            db.get(User, reviewer_id).allowed_districts = []
        assert keys.isdisjoint(row["key"] for row in entries(admin, "tasks")["items"])
        with SessionLocal.begin() as db:
            db.get(User, reviewer_id).allowed_districts = None
            db.get(StationApplication, app_id).status = "rejected"
            db.get(StaffApplication, staff_id).status = "rejected"
            db.get(Registration, registration_id).status = "rejected"
            db.add(
                ApprovalAction(
                    application_id=app_id,
                    actor_id=reviewer_id,
                    action="reject",
                    comment="请补充验收材料",
                )
            )
        assert keys.isdisjoint(row["key"] for row in entries(admin, "tasks")["items"])
        items = entries(recipient, "messages")["items"]
        assert any(
            i["target"] == "application"
            and i["record_id"] == app_id
            and i["note"] == "请补充验收材料"
            for i in items
        )
        assert not any(
            i["target"] == "application" and i["record_id"] == app_id
            for i in entries(outsider, "messages")["items"]
        )
    finally:
        with SessionLocal.begin() as db:
            db.execute(delete(ApprovalAction).where(ApprovalAction.application_id == app_id))
            db.execute(delete(StaffApplication).where(StaffApplication.id == staff_id))
            db.execute(delete(Registration).where(Registration.id == registration_id))
