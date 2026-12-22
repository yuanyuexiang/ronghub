"""Operator-only history for automatic verification and station inventory pulls."""

from datetime import datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict
from sqlalchemy import func, select

from app.authorization import require
from app.charging_pull_logs import PullLogView, read_log
from app.dependencies import SnapshotActor
from app.models import ChargingPullLog as Call
from app.models import SyncTask, now
from app.operational_contracts import StationPullSummary
from app.reporting import SnapshotDB
from app.routers.sync import own_operator_id

router = APIRouter(prefix="/api/v1/charging-interfaces/me/records", tags=["charging-interfaces"])
Method = Literal["query_token", "query_stations_info"]
State = Literal["pending", "running", "retry", "failed", "succeeded"]


class PullCall(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    attempt: int
    sequence: int
    method: Method
    page: int | None
    requested_at: datetime
    duration_ms: int
    http_status: int | None
    error: str | None
    available: bool


class PullRecord(StationPullSummary):
    id: int
    purpose: Literal["verify", "inventory"]
    trigger: str | None
    status: State
    created_at: datetime
    completed_at: datetime | None
    attempts: int
    result: dict[str, int]
    error: str | None
    call_count: int
    methods: list[Method]
    duration_ms: int | None
    last_http_status: int | None


class PullRecordDetail(PullRecord):
    calls: list[PullCall]


class PullRecordPage(BaseModel):
    items: list[PullRecord]
    total: int
    page: int
    page_size: int


def scope(db, user):
    require(db, user, "applications.read")
    return (
        SyncTask.operator_id == own_operator_id(db, user),
        SyncTask.source.startswith("customer-"),
        SyncTask.purpose.in_(("verify", "inventory")),
    )


def summary(task, stats):
    count, duration, status, methods = stats or (0, None, None, [])
    return PullRecord(
        id=task.id,
        purpose=task.purpose,
        trigger=task.pull_trigger,
        status=task.status,
        created_at=task.created_at,
        completed_at=task.completed_at,
        attempts=task.attempts,
        result=task.result or {},
        pull_mode=task.pull_mode,
        query_since=task.query_since,
        ledger_stations=task.ledger_stations,
        error=task.error,
        call_count=count,
        methods=sorted(methods),
        duration_ms=duration,
        last_http_status=status,
    )


@router.get("", response_model=PullRecordPage)
def records(
    user: SnapshotActor,
    db: SnapshotDB,
    method: Method | None = None,
    status: State | None = None,
    from_at: datetime | None = None,
    to_at: datetime | None = None,
    page: int = Query(1, ge=1, le=10000),
    page_size: int = Query(20, ge=1, le=100),
):
    filters = list(scope(db, user))
    if any(v is not None and v.utcoffset() is None for v in (from_at, to_at)):
        raise HTTPException(422, "时间筛选须包含时区")
    if from_at and to_at and from_at >= to_at:
        raise HTTPException(422, "开始时间须早于结束时间")
    if status:
        filters.append(SyncTask.status == status)
    if from_at:
        filters.append(SyncTask.created_at >= from_at)
    if to_at:
        filters.append(SyncTask.created_at < to_at)
    if method:
        filters.append(
            select(Call.id).where(Call.task_id == SyncTask.id, Call.method == method).exists()
        )
    total = db.scalar(select(func.count()).select_from(SyncTask).where(*filters))
    tasks = db.scalars(
        select(SyncTask)
        .where(*filters)
        .order_by(SyncTask.created_at.desc(), SyncTask.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    # Only aggregate this page. The list never loads encrypted bodies.
    stats = (
        select(
            Call.task_id,
            func.count().label("calls"),
            func.sum(Call.duration_ms).label("duration"),
            func.max(Call.id).label("last_id"),
            func.array_agg(Call.method.distinct()).label("methods"),
        )
        .where(Call.task_id.in_([t.id for t in tasks]))
        .group_by(Call.task_id)
        .subquery()
    )
    by_task = {
        task_id: (count, duration, status_code, methods)
        for task_id, count, duration, status_code, methods in db.execute(
            select(
                stats.c.task_id, stats.c.calls, stats.c.duration, Call.http_status, stats.c.methods
            ).join(Call, Call.id == stats.c.last_id)
        )
    }
    return PullRecordPage(
        items=[summary(task, by_task.get(task.id)) for task in tasks],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/{task_id}", response_model=PullRecordDetail)
def detail(task_id: int, user: SnapshotActor, db: SnapshotDB):
    task = db.scalar(select(SyncTask).where(*scope(db, user), SyncTask.id == task_id))
    if not task:
        raise HTTPException(404, "拉取记录不存在")
    rows = db.execute(
        select(
            Call.id,
            Call.attempt,
            Call.sequence,
            Call.method,
            Call.page,
            Call.requested_at,
            Call.duration_ms,
            Call.http_status,
            Call.error,
            (Call.sealed_log.is_not(None) & (Call.expires_at > now())).label("available"),
        )
        .where(Call.task_id == task.id)
        .order_by(Call.attempt, Call.sequence)
    )
    calls = [PullCall.model_validate(row) for row in rows]
    stats = (
        (
            len(calls),
            sum(c.duration_ms for c in calls),
            calls[-1].http_status,
            {c.method for c in calls},
        )
        if calls
        else None
    )
    return PullRecordDetail(**summary(task, stats).model_dump(), calls=calls)


@router.get("/{task_id}/calls/{call_id}", response_model=PullLogView)
def call_log(task_id: int, call_id: int, user: SnapshotActor, db: SnapshotDB):
    require(db, user, "applications.submit")
    row = db.execute(
        select(SyncTask, Call)
        .join(Call, Call.task_id == SyncTask.id)
        .where(
            *scope(db, user),
            SyncTask.id == task_id,
            Call.id == call_id,
            Call.expires_at > now(),
            Call.sealed_log.is_not(None),
        )
    ).one_or_none()
    if not row:
        raise HTTPException(404, "未留存报文或已超过保留期限")
    return read_log(*row)
