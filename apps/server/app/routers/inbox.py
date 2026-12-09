from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app import inbox
from app.dependencies import DB, Actor, SnapshotActor
from app.reporting import SnapshotDB

router = APIRouter(prefix="/api/v1/inbox", tags=["inbox"])


class InboxItem(BaseModel):
    key: str
    target: Literal[
        "staff",
        "registration",
        "application",
        "charging_interface",
        "charging_push",
        "subsidy",
        "rating",
        "inspection",
        "hazard",
        "alert",
        "notice",
        "staff_account",
        "enterprise_account",
    ]
    record_id: int
    application_kind: str | None
    title: str
    subject: str
    note: str
    occurred_at: datetime
    task: bool
    urgent: bool
    unread: bool


class InboxCounter(BaseModel):
    pending: int
    unread: int


class InboxPage(InboxCounter):
    items: list[InboxItem]
    has_more: bool


class MarkRead(BaseModel):
    key: str | None = Field(default=None, min_length=1, max_length=100)


class ReadResult(BaseModel):
    marked: int


def counts(db, user, rows):
    return (
        db.execute(
            select(
                func.count().filter(rows.c.task).label("pending"),
                func.count().filter(~rows.c.task, inbox.unread(rows, user)).label("unread"),
            ).select_from(rows)
        )
        .mappings()
        .one()
    )


@router.get("/count", response_model=InboxCounter)
def counter(user: SnapshotActor, db: SnapshotDB):
    return counts(db, user, inbox.entries(db, user))


@router.get("", response_model=InboxPage)
def listing(
    user: SnapshotActor,
    db: SnapshotDB,
    kind: Literal["tasks", "messages"] = "tasks",
    offset: int = Query(0, ge=0, le=2147483647),
):
    rows = inbox.entries(db, user)
    unread = inbox.unread(rows, user)
    stmt = (
        select(rows, (~rows.c.task & unread).label("unread"))
        .where(rows.c.task == (kind == "tasks"))
        .order_by(rows.c.urgent.desc(), rows.c.occurred_at.desc(), rows.c.key.desc())
        .offset(offset)
        .limit(21)
    )
    items = db.execute(stmt).mappings().all()
    return {**counts(db, user, rows), "items": items[:20], "has_more": len(items) > 20}


@router.post("/read", response_model=ReadResult)
def mark_read(body: MarkRead, user: Actor, db: DB):
    return {"marked": inbox.read_messages(db, user, body.key)}
