import csv
import io
import secrets
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.db import SessionLocal
from app.main import app
from app.models import Audit, RoleProfile, User


def test_audit_filters_redaction_paging_and_permissions(accounts, staff):
    names, password, _ = accounts
    created = datetime(2026, 10, 5, 0, 0, tzinfo=UTC)
    profile_id = None
    with SessionLocal.begin() as db:
        uid = db.scalar(select(User.id).where(User.username == names[0]))
        reg_id = db.scalar(select(User.id).where(User.username == staff[0][0]))
        for i in range(25):
            db.add(
                Audit(
                    user_id=uid,
                    action="password.reset",
                    object_id=uid,
                    created_at=created,
                    detail={
                        "version": i,
                        "scores": {
                            "valid": "95",
                            "missing": None,
                            "secret": "secret-proof",
                            "invalid": "NaN",
                            "boolean": True,
                        },
                        "password": "secret-proof",
                        "token": "secret-proof",
                        "target_username": names[0],
                        "before": {"enabled": True, "password_hash": "secret-proof"},
                        "arbitrary": {"secret": "secret-proof"},
                    },
                )
            )
        db.add(
            Audit(
                user_id=uid,
                action="sync.enqueue",
                object_id=uid,
                created_at=created + timedelta(days=1),
                detail={"source": "demo"},
            )
        )
        db.add_all(
            Audit(
                user_id=uid,
                action=action,
                created_at=created + timedelta(days=1),
                detail={"rows": 12},
            )
            for action in (
                "ratings.process.export",
                "subsidy.statistics.export",
                "content.notice_export",
                "subsidy.record_disbursement",
            )
        )
    clients = [TestClient(app, client=("audit-" + secrets.token_hex(8), 1)) for _ in range(3)]
    try:
        for client, username in zip(clients, [staff[0][0], names[0], staff[0][1]]):
            assert (
                client.post(
                    "/api/v1/auth/login", json={"username": username, "password": password}
                ).status_code
                == 200
            )
        reg, operator, association = clients
        assert TestClient(app).get("/api/v1/audits").status_code == 401
        assert operator.get("/api/v1/audits").status_code == 403
        assert association.get("/api/v1/audits").status_code == 403
        params = {
            "actor": names[0],
            "action": "password.reset",
            "object_id": uid,
            "start_at": created.isoformat(),
            "end_at": (created + timedelta(days=1)).isoformat(),
        }
        result = reg.get("/api/v1/audits", params=params)
        assert result.status_code == 200
        body = result.json()
        assert body["total"] == 25 and len(body["items"]) == 20
        assert "secret-proof" not in result.text and "password_hash" not in result.text
        assert body["items"][0]["detail"]["before"] == {"enabled": True}
        assert body["items"][0]["detail"]["scores"] == {"valid": "95", "missing": None}
        by_verb = {**params, "action": "", "verb": "enqueue"}
        by_verb["end_at"] = (created + timedelta(days=2)).isoformat()
        verb_rows = reg.get("/api/v1/audits", params=by_verb).json()["items"]
        assert [row["action"] for row in verb_rows] == ["sync.enqueue"]
        assert reg.get("/api/v1/audits", params={"verb": "Bad Verb"}).status_code == 422
        presentation_query = {"actor": names[0], "operation_type": "export"}
        response = reg.get("/api/v1/audits", params=presentation_query)
        assert response.status_code == 200
        exports = response.json()
        assert exports["operation_types"]["export"] == "导出"
        summaries = {row["action"]: row["summary"] for row in exports["items"]}
        assert summaries == {
            "ratings.process.export": "导出星级评审过程 · 12 条",
            "subsidy.statistics.export": "导出补贴统计 · 12 条",
            "content.notice_export": "导出通知记录 · 12 条",
        }
        exported_types = reg.get("/api/v1/audits/export", params=presentation_query)
        export_rows = csv.DictReader(io.StringIO(exported_types.text.lstrip("\ufeff")))
        assert all(row["operation_type"] == "导出" for row in exports["items"])
        assert {row["动作代码"]: row["操作内容"] for row in export_rows} == summaries
        rows = reg.get(
            "/api/v1/audits", params={**presentation_query, "operation_type": "disburse"}
        ).json()["items"]
        assert [(row["action"], row["operation_type"]) for row in rows] == [
            ("subsidy.record_disbursement", "登记发放")
        ]
        assert reg.get("/api/v1/audits", params={"operation_type": "unknown"}).status_code == 422
        assert body["items"][0]["result"] == "committed"
        assert body["items"][0]["menu"] == "账号与权限"
        assert (
            reg.get("/api/v1/audits", params={**params, "menu": "accounts"}).json()["total"] == 25
        )
        assert reg.get("/api/v1/audits", params={**params, "menu": "stations"}).json()["total"] == 0
        assert reg.get("/api/v1/audits", params={"menu": "unknown"}).status_code == 422
        exported = reg.get("/api/v1/audits/export", params={**params, "menu": "accounts"})
        assert exported.status_code == 200
        assert len(list(csv.DictReader(io.StringIO(exported.text.lstrip("\ufeff"))))) == 25
        assert "secret-proof" not in exported.text and "password_hash" not in exported.text
        for client in (operator, association):
            assert client.get("/api/v1/audits/export", params=params).status_code == 403

        second = reg.get("/api/v1/audits", params={**params, "page": 2}).json()
        assert len(second["items"]) == 5
        ids = [row["id"] for row in body["items"] + second["items"]]
        assert ids == sorted(ids, reverse=True) and len(set(ids)) == 25
        assert (
            reg.get("/api/v1/audits", params={**params, "actor": names[0] + "%"}).json()["total"]
            == 0
        )
        assert (
            reg.get("/api/v1/audits", params={**params, "object_id": uid + 999999}).json()["total"]
            == 0
        )
        assert (
            reg.get("/api/v1/audits", params={"start_at": "2026-10-05T00:00:00"}).status_code == 422
        )
        assert (
            reg.get(
                "/api/v1/audits",
                params={"start_at": created.isoformat(), "end_at": created.isoformat()},
            ).status_code
            == 422
        )
        for invalid in [{"page": 0}, {"page_size": 101}]:
            assert reg.get("/api/v1/audits", params=invalid).status_code == 422
        with SessionLocal.begin() as db:
            user = db.get(User, reg_id)
            user.allowed_districts = ["测试"]
        assert reg.get("/api/v1/audits").status_code == 403
        assert reg.get("/api/v1/audits/export").status_code == 403
        with SessionLocal.begin() as db:
            user = db.get(User, reg_id)
            user.allowed_districts = None
            profile = RoleProfile(
                name="audit-denied-" + secrets.token_hex(8),
                base_role="regulator",
                permissions=["audits.read"],
            )
            db.add(profile)
            db.flush()
            profile_id = profile.id
            user.role_profile_id = profile.id
        assert reg.get("/api/v1/audits").status_code == 200
        assert reg.get("/api/v1/audits/export").status_code == 403
    finally:
        for client in clients:
            client.close()
        with SessionLocal.begin() as db:
            user = db.get(User, reg_id)
            user.role_profile_id = None
            user.allowed_districts = None
            if profile_id:
                db.execute(delete(RoleProfile).where(RoleProfile.id == profile_id))
            db.execute(
                delete(Audit).where(
                    (Audit.user_id == uid)
                    | ((Audit.user_id == reg_id) & (Audit.action == "audits.export"))
                )
            )
