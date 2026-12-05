"""Station rows open pending reviews directly (prototype Vs68hP1nx / Oj8LDCEPD)."""

import secrets

from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.db import SessionLocal
from app.main import app
from app.models import ApprovalAction, Station, User
from app.workflows import act, create


def test_staff_rows_flag_pending_reviews_and_only_rejection_needs_a_reason(accounts, staff):
    names, password, stations = accounts
    with SessionLocal.begin() as db:
        owner = db.scalar(select(User).where(User.username == names[0]))
        application = create(db, owner, stations[0], "access", {"proof": "演示材料"})
        act(db, owner, application.id, "submit", 1, "")
        aid = application.id
        name = db.get(Station, stations[0]).name
    reg = TestClient(app, client=("review-entry-" + secrets.token_hex(6), 1))
    try:
        login = reg.post("/api/v1/auth/login", json={"username": staff[0][0], "password": password})
        assert login.status_code == 200, login.text
        headers = {"x-csrf-token": login.json()["csrf_token"]}
        params = {"q": name, "location": "all", "include_application_state": True}
        listed = reg.get("/api/v1/map/stations", params=params)
        assert listed.status_code == 200, listed.text
        assert listed.json()["pending_reviews"] == {str(stations[0]): ["access"]}
        plain = reg.get("/api/v1/map/stations", params={"q": name, "location": "all"}).json()
        assert plain["pending_reviews"] == {}
        url = f"/api/v1/applications/{aid}/actions"
        rejected = reg.post(
            url, json={"action": "reject", "version": 2, "comment": " "}, headers=headers
        )
        assert rejected.status_code == 422 and "驳回原因" in rejected.text
        approved = reg.post(
            url, json={"action": "approve", "version": 2, "comment": ""}, headers=headers
        )
        assert approved.status_code == 200, approved.text
        after = reg.get("/api/v1/map/stations", params=params).json()
        assert after["pending_reviews"] == {}
        # Prototype hXzkOLzIR shows the submitter; reviewer accounts stay unnamed.
        history = reg.get(f"/api/v1/applications/{aid}").json()["history"]
        named = {(h["action"], h["actor_name"]) for h in history}
        assert ("submit", names[0]) in named and ("approve", None) in named
    finally:
        # The staff fixture deletes its accounts; drop the review actions they authored first.
        with SessionLocal.begin() as db:
            reviewer = db.scalar(select(User.id).where(User.username == staff[0][0]))
            db.execute(delete(ApprovalAction).where(ApprovalAction.actor_id == reviewer))
