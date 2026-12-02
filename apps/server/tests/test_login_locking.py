"""Login must not conflict with business FK key-share locks in reverse order."""

import secrets
import time
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient
from sqlalchemy import select, text

from app.db import SessionLocal
from app.main import app
from app.models import ApprovalAction, Operator, StationApplication, User


def test_login_and_business_foreign_keys_do_not_deadlock(accounts):
    names, password, stations = accounts
    with SessionLocal.begin() as db:
        user = db.scalar(select(User).where(User.username == names[0]))
        uid, oid = user.id, user.operator_id
        application = StationApplication(
            station_id=stations[0], operator_id=oid, applicant_id=uid, kind="access", payload={}
        )
        db.add(application)
        db.flush()
        aid = application.id
    client = TestClient(app, client=("lock-test-" + secrets.token_hex(8), 1))
    business = SessionLocal()
    pool = ThreadPoolExecutor(max_workers=1)
    try:
        # This is the row lock acquired by a real operator FK insert, held until commit.
        business.execute(
            select(Operator.id).where(Operator.id == oid).with_for_update(read=True, key_share=True)
        )
        pending = pool.submit(
            client.post, "/api/v1/auth/login", json={"username": names[0], "password": password}
        )
        deadline = time.monotonic() + 5
        while True:
            with SessionLocal() as observer:
                waiting = observer.scalar(
                    text(
                        "SELECT count(*) FROM pg_stat_activity WHERE state='active' AND wait_event_type='Lock' AND query LIKE '%WHERE operators.id%' AND query LIKE '%FOR UPDATE%'"
                    )
                )
            if waiting:
                break
            assert not pending.done(), "Login unexpectedly skipped company locking"
            assert time.monotonic() < deadline, "Did not observe the intended company lock wait"
            time.sleep(0.02)
        # User FK key-share must remain compatible with the login's non-key update lock.
        business.add(
            ApprovalAction(
                application_id=aid, actor_id=uid, action="create", comment="并发外键演示"
            )
        )
        business.commit()
        assert pending.result(timeout=10).status_code == 200
    finally:
        business.rollback()
        business.close()
        pool.shutdown(wait=True, cancel_futures=True)
        client.close()


def test_successful_login_prunes_expired_sessions_and_stale_throttles(accounts):
    from datetime import timedelta

    from sqlalchemy import delete

    from app.dependencies import token_hash
    from app.models import LoginSession, LoginThrottle, now

    names, password, _ = accounts
    stale_key = token_hash("account:stale-" + secrets.token_hex(8))
    fresh_key = token_hash("account:fresh-" + secrets.token_hex(8))
    with SessionLocal.begin() as db:
        uid = db.scalar(select(User.id).where(User.username == names[0]))
        db.add_all(
            [
                LoginSession(
                    token_hash=token_hash("expired-" + secrets.token_hex(8)),
                    user_id=uid,
                    expires_at=now() - timedelta(minutes=1),
                    csrf="x",
                ),
                LoginThrottle(key=stale_key, attempts=3, window_end=now() - timedelta(hours=2)),
                LoginThrottle(key=fresh_key, attempts=3, window_end=now() + timedelta(minutes=5)),
            ]
        )
    try:
        client = TestClient(app, client=("prune-test-" + secrets.token_hex(8), 1))
        login = client.post("/api/v1/auth/login", json={"username": names[0], "password": password})
        assert login.status_code == 200
        assert client.get("/api/v1/auth/me").status_code == 200
        with SessionLocal() as db:
            sessions = db.scalars(select(LoginSession).where(LoginSession.user_id == uid)).all()
            assert sessions and all(s.expires_at > now() for s in sessions)
            assert db.get(LoginThrottle, stale_key) is None
            assert db.get(LoginThrottle, fresh_key) is not None
    finally:
        with SessionLocal.begin() as db:
            db.execute(delete(LoginThrottle).where(LoginThrottle.key.in_([stale_key, fresh_key])))
