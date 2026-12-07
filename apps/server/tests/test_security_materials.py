import secrets
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select

from app import security
from app.config import Settings, settings
from app.db import SessionLocal
from app.main import app
from app.models import User


def client():
    return TestClient(app, client=("test-" + secrets.token_hex(5), 5000))


def login(c, username, password):
    r = c.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200
    return {"x-csrf-token": r.json()["csrf_token"]}


def test_login_limit_origin_and_disabled_session(accounts):
    names, password, _ = accounts
    with client() as c:
        assert (
            c.post(
                "/api/v1/auth/login",
                headers={"Origin": "https://evil.invalid"},
                json={"username": names[0], "password": password},
            ).status_code
            == 403
        )
        for _ in range(5):
            assert (
                c.post(
                    "/api/v1/auth/login", json={"username": names[0], "password": "wrong"}
                ).status_code
                == 401
            )
        r = c.post("/api/v1/auth/login", json={"username": names[0], "password": password})
        assert r.status_code == 429
        assert 0 < int(r.headers["Retry-After"]) <= 900
    with client() as c:
        login(c, names[1], password)
        with SessionLocal.begin() as db:
            db.scalar(select(User).where(User.username == names[1])).enabled = False
        assert c.get("/api/v1/auth/me").status_code == 401


def test_local_login_window_replaces_previous_lock_and_reports_remaining_time(
    accounts, monkeypatch
):
    names, password, _ = accounts
    username = names[0]
    stamp = security.now()
    monkeypatch.setattr(security, "now", lambda: stamp)
    monkeypatch.setattr(settings, "login_throttle_window_seconds", 900)

    local = Settings(
        database_url="postgresql://unused",
        demo_mode=True,
        login_throttle_window_seconds=30,
        allowed_origins=["http://127.0.0.1:3080"],
        _env_file=None,
    )
    with client() as c:

        def attempt(candidate):
            return c.post("/api/v1/auth/login", json={"username": username, "password": candidate})

        for _ in range(5):
            assert attempt("wrong").status_code == 401
        assert attempt(password).headers["Retry-After"] == "900"

        monkeypatch.setattr(
            settings, "login_throttle_window_seconds", local.login_throttle_window_seconds
        )
        for _ in range(5):
            assert attempt("wrong").status_code == 401
        response = attempt(password)
        assert response.status_code == 429
        assert response.headers["Retry-After"] == "30"
        assert "30秒" in response.json()["detail"]
        stamp += timedelta(seconds=12)
        assert attempt(password).headers["Retry-After"] == "18"
        stamp += timedelta(seconds=18)
        assert attempt(password).status_code == 200


@pytest.mark.parametrize(
    ("demo_mode", "allowed_origins"),
    [(False, ["http://127.0.0.1:3080"]), (True, ["https://example.com"])],
)
def test_short_login_window_is_only_available_to_loopback_demos(demo_mode, allowed_origins):
    with pytest.raises(ValidationError, match="loopback-only demo"):
        Settings(
            database_url="postgresql://unused",
            demo_mode=demo_mode,
            sms_mode="disabled",
            login_throttle_window_seconds=30,
            allowed_origins=allowed_origins,
            _env_file=None,
        )


def test_material_upload_access_and_frozen_submission(accounts, tmp_path, monkeypatch):
    names, password, stations = accounts
    monkeypatch.setattr(settings, "storage_path", str(tmp_path))
    with client() as a, client() as b:
        ah = login(a, names[0], password)
        bh = login(b, names[1], password)
        r = a.post(
            "/api/v1/applications", headers=ah, json={"station_id": stations[0], "kind": "access"}
        )
        assert r.status_code == 201
        application = r.json()
        aid = application["id"]
        updated = a.patch(
            f"/api/v1/applications/{aid}", headers=ah, json={"version": 1, "note": "材料核对说明"}
        )
        assert updated.status_code == 200 and updated.json()["version"] == 2
        assert (
            a.patch(
                f"/api/v1/applications/{aid}", headers=ah, json={"version": 1, "note": "过期编辑"}
            ).status_code
            == 409
        )
        url = f"/api/v1/applications/{aid}/attachments"
        assert (
            a.post(
                url, headers=ah, files={"file": ("bad.html", b"<html>bad</html>", "text/html")}
            ).status_code
            == 415
        )
        content = b"%PDF-1.4\nDemonstration material"
        r = a.post(url, headers=ah, files={"file": ("../../proof.pdf", content, "application/pdf")})
        assert r.status_code == 201
        attachment = r.json()
        assert attachment["filename"] == "proof.pdf"
        file_url = f"/api/v1/attachments/{attachment['id']}/download"
        assert a.get(file_url).content == content
        assert a.get(file_url).headers["Cache-Control"] == "no-store"
        assert b.get(file_url).status_code == 404
        assert b.get(url).status_code == 404
        assert b.post(url, headers=bh, files={"file": ("proof.pdf", content)}).status_code == 404
        assert (
            a.post(
                url, headers=ah, files={"file": ("large.pdf", b"%PDF-" + b"x" * (5 * 1024 * 1024))}
            ).status_code
            == 413
        )
        assert len(list(tmp_path.iterdir())) == 1
        assert (
            a.post(
                f"/api/v1/applications/{aid}/actions",
                headers=ah,
                json={"action": "submit", "version": 2},
            ).status_code
            == 200
        )
        assert a.post(url, headers=ah, files={"file": ("proof.pdf", content)}).status_code == 409
        assert a.delete(f"/api/v1/attachments/{attachment['id']}", headers=ah).status_code == 409
