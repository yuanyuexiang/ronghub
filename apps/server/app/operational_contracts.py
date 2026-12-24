"""Operational API shapes: public metadata excludes worker lease credentials."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field

from app.decimal_contracts import DecimalText

Count = Annotated[int, Field(strict=True, ge=0)]


class SyncAccepted(BaseModel):
    id: int
    status: str


class StationPullSummary(BaseModel):
    pull_mode: Literal["incremental", "full"] | None = None
    query_since: datetime | None = None
    ledger_stations: Count | None = None
    result: dict[str, Count] | None


class SyncTaskItem(SyncAccepted, StationPullSummary):
    request_key: str
    source: str
    operator_id: int
    attempts: Count
    error: str | None
    created_at: str
    completed_at: str | None
    purpose: str = "inventory"
    trigger: str | None = None
    difference_count: Count | None = None
    query_day: str | None = None


class SyncTaskList(BaseModel):
    items: list[SyncTaskItem]


class LegacyAlertRule(BaseModel):
    id: int
    code: str
    version: int
    name: str
    metric: str
    unit: str
    trigger_value: DecimalText
    recover_value: DecimalText
    notifications_enabled: bool
    is_demo: bool


class LegacyAlertRules(BaseModel):
    items: list[LegacyAlertRule]


class LegacyRuleCreated(BaseModel):
    id: int


class LegacySampleResult(BaseModel):
    outcome: Literal["ignored_stale", "opened", "merged", "recovered", "normal"]
    event_id: int | None
