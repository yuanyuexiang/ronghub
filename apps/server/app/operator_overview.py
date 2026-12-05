"""Operator workbench figures for prototype a5f7lKByn (接入汇总).

Every figure is limited to the caller's station scope and to the modules the caller may read;
a figure the caller may not read is None rather than zero.
"""

from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal

from pydantic import BaseModel
from sqlalchemy import distinct, func, select

from app import content, rating_results
from app.authorization import permissions
from app.models import (
    ApprovalAction,
    Article,
    ArticleReply,
    ChargingOrder,
    Equipment,
    HazardCase,
    InspectionTask,
    Station,
    StationApplication,
    SubsidyClaim,
    now,
)
from app.scopes import station_scope

ACCESSED = ("access_approved", "accepted", "operating")


class StationFigures(BaseModel):
    accessed: int
    starred: int
    charging: int
    swapping: int


class PileFigures(BaseModel):
    total: int
    dc: int
    ac: int


class Totals(BaseModel):
    charge_count: int | None
    energy_kwh: str | None
    duration_hours: str | None
    subsidy_yuan: str | None


class AccessFigures(BaseModel):
    applications: int
    approved: int
    # Approved stations / stations that applied, one decimal; None before any application.
    approval_rate: str | None


class NoticeBadges(BaseModel):
    supervision: int | None
    review_results: int | None
    inspections: int | None
    hazards: int | None


class OperatorOverview(BaseModel):
    stations: StationFigures
    piles: PileFigures
    totals: Totals
    access: AccessFigures | None
    notices: NoticeBadges


def plain(value, places="0.01"):
    return str(Decimal(value or 0).quantize(Decimal(places), rounding=ROUND_HALF_UP))


def report(db, user):
    granted = permissions(db, user)
    scoped = station_scope(select(Station.id), user)
    stations = list(
        db.execute(
            station_scope(select(Station.id, Station.station_type, Station.status), user)
        )
    )
    accessed = [(sid, kind, status) for sid, kind, status in stations if status in ACCESSED]
    accessed_ids = [sid for sid, _, _ in accessed]
    ratings = rating_results.latest_by_station(db, [sid for sid, _, _ in stations])
    status_of = {sid: status for sid, _, status in stations}
    starred = sum(
        1
        for sid, item in ratings.items()
        if rating_results.effective(item, station_status=status_of[sid])["effective_stars"]
    )
    piles = dict(
        db.execute(
            select(Equipment.equipment_type, func.count())
            .where(Equipment.station_id.in_(accessed_ids))
            .group_by(Equipment.equipment_type)
        ).all()
    )
    totals = {"charge_count": None, "energy_kwh": None, "duration_hours": None}
    if "orders.read" in granted:
        count, kwh, seconds = db.execute(
            select(
                func.count(ChargingOrder.id),
                func.sum(ChargingOrder.kwh),
                func.sum(ChargingOrder.duration_seconds),
            ).where(ChargingOrder.station_id.in_(scoped))
        ).one()
        totals = {
            "charge_count": count,
            "energy_kwh": plain(kwh),
            "duration_hours": plain(Decimal(seconds or 0) / 3600, "0.1"),
        }
    subsidy = None
    if "subsidy.read" in granted:
        subsidy = plain(
            db.scalar(
                select(func.sum(SubsidyClaim.adjusted_amount)).where(
                    SubsidyClaim.station_id.in_(scoped),
                    SubsidyClaim.status.in_(["approved", "disbursed"]),
                )
            )
        )
    access = None
    if "applications.read" in granted:
        applied = select(StationApplication.station_id).where(
            StationApplication.station_id.in_(scoped),
            StationApplication.kind == "access",
            StationApplication.status != "draft",
        )
        applications = db.scalar(select(func.count(distinct(applied.subquery().c.station_id))))
        approved = db.scalar(
            select(func.count(distinct(StationApplication.station_id))).where(
                StationApplication.station_id.in_(scoped),
                StationApplication.kind == "access",
                StationApplication.status == "approved",
            )
        )
        access = {
            "applications": applications,
            "approved": approved,
            "approval_rate": plain(Decimal(approved) * 100 / applications, "0.1")
            if applications
            else None,
        }
    since = now() - timedelta(days=30)
    notices = {
        "supervision": None,
        "review_results": None,
        "inspections": None,
        "hazards": None,
    }
    if "content.read" in granted and user.role == "operator":
        replied = (
            select(ArticleReply.id)
            .where(
                ArticleReply.article_id == Article.id,
                ArticleReply.operator_id == user.operator_id,
            )
            .correlate(Article)
            .exists()
        )
        notices["supervision"] = db.scalar(
            content.visible(select(func.count(Article.id)), user).where(
                Article.kind == "notice", ~replied
            )
        )
    if "applications.read" in granted:
        notices["review_results"] = db.scalar(
            select(func.count(ApprovalAction.id))
            .join(StationApplication, StationApplication.id == ApprovalAction.application_id)
            .where(
                StationApplication.station_id.in_(scoped),
                ApprovalAction.action.in_(["approve", "reject"]),
                ApprovalAction.created_at >= since,
            )
        )
    if "inspections.read" in granted:
        notices["inspections"] = db.scalar(
            select(func.count(InspectionTask.id)).where(
                InspectionTask.station_id.in_(scoped),
                InspectionTask.status.in_(["assigned", "returned"]),
            )
        )
    if "hazards.read" in granted:
        notices["hazards"] = db.scalar(
            select(func.count(HazardCase.id)).where(
                HazardCase.station_id.in_(scoped), HazardCase.status == "tracking"
            )
        )
    return OperatorOverview(
        stations={
            "accessed": len(accessed),
            "starred": starred,
            "charging": sum(1 for _, kind, _ in accessed if kind == "charging"),
            "swapping": sum(1 for _, kind, _ in accessed if kind == "swapping"),
        },
        piles={
            "total": sum(piles.values()),
            "dc": piles.get("dc", 0),
            "ac": piles.get("ac", 0),
        },
        totals={**totals, "subsidy_yuan": subsidy},
        access=access,
        notices=notices,
    )
