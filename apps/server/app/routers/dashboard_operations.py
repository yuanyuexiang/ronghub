from datetime import date, datetime
from typing import Annotated

from fastapi import APIRouter, Query

from app import dashboard_operations, operator_overview
from app.charging_report import BEIJING, Period
from app.dependencies import SnapshotActor
from app.reporting import SnapshotDB

router = APIRouter(prefix="/api/v1/dashboard", tags=["dashboard"])


class OperationsQuery(dashboard_operations.OperationsFilters):
    period: Period = "day"
    period_date: date | None = None
    include_daily_trend: bool = False


@router.get("/operations", response_model=dashboard_operations.OperationsDashboard)
def report(user: SnapshotActor, db: SnapshotDB, query: Annotated[OperationsQuery, Query()]):
    point = query.period_date or datetime.now(BEIJING).date()
    filters = dashboard_operations.OperationsFilters.model_validate(
        query.model_dump(exclude={"period", "period_date", "include_daily_trend"})
    )
    return dashboard_operations.report(
        db, user, query.period, point, query.include_daily_trend, filters
    )


@router.get("/operator-overview", response_model=operator_overview.OperatorOverview)
def operator_workbench(user: SnapshotActor, db: SnapshotDB):
    """Prototype a5f7lKByn (接入汇总) figures, scoped and capability-filtered."""
    return operator_overview.report(db, user)
