"""Persistent fixed-window login throttling; do not trust forwarded headers here."""

from datetime import timedelta
from math import ceil

from fastapi import HTTPException
from sqlalchemy import case, select
from sqlalchemy.dialects.postgresql import insert

from app.config import DEFAULT_LOGIN_THROTTLE_SECONDS, settings
from app.dependencies import token_hash
from app.models import LoginThrottle, now


def _throttle_key(label: str, value: str) -> str:
    key = f"{label}:{value}"
    seconds = settings.login_throttle_window_seconds
    if seconds != DEFAULT_LOGIN_THROTTLE_SECONDS:
        # Each local test window has its own counters, including after a restart.
        key = f"local-login:{seconds}:{key}"
    return token_hash(key)


def throttle(db, username: str, address: str):
    current = now()
    seconds = settings.login_throttle_window_seconds
    next_end = current + timedelta(seconds=seconds)
    expired = LoginThrottle.window_end <= current
    for label, value, limit in [("ip", address, 40), ("account", username, 5)]:
        key = _throttle_key(label, value)
        count, window_end = db.execute(
            insert(LoginThrottle)
            .values(key=key, attempts=1, window_end=next_end)
            .on_conflict_do_update(
                index_elements=["key"],
                set_={
                    "attempts": case((expired, 1), else_=LoginThrottle.attempts + 1),
                    "window_end": case((expired, next_end), else_=LoginThrottle.window_end),
                },
            )
            .returning(LoginThrottle.attempts, LoginThrottle.window_end)
        ).one()
        db.commit()
        if count > limit:
            remaining = max(1, ceil((window_end - current).total_seconds()))
            wait = f"{remaining}秒" if remaining < 60 else f"约{ceil(remaining / 60)}分钟"
            raise HTTPException(
                429, f"尝试次数过多，请{wait}后重试", headers={"Retry-After": str(remaining)}
            )


def clear_account(db, username):
    row = db.scalar(
        select(LoginThrottle)
        .where(LoginThrottle.key == _throttle_key("account", username))
        .with_for_update()
    )
    if row:
        row.attempts = 0
