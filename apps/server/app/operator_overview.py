"""Operator workbench figures for prototype a5f7lKByn (接入汇总).

Every figure is limited to the caller's station scope and to the modules the caller may read;
a figure the caller may not read is None rather than zero.
"""

from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal

from pydantic import BaseModel
from sqlalchemy import distinct, func, select, tuple_

from app import content, rating_results
from app.authorization import permissions
from app.charging_interfaces import configured_source
from app.models import (
    ApprovalAction,
    Article,
    ArticleReply,
    ChargingOrder,
    Connector,
    Equipment,
    HazardCase,
    InspectionTask,
    Station,
    StationApplication,
    SubsidyClaim,
    SyncTask,
    now,
)
from app.scopes import station_scope

ACCESSED = ("access_approved", "accepted", "operating")


class StationFigures(BaseModel):
    accessed: int
    starred: int | None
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


class SyncedStation(BaseModel):
    id: int
    name: str
    district: str
    status: str


class CustomerInventory(BaseModel):
    stations: int
    pending_stations: int
    equipment: int
    connectors: int
    last_success_at: datetime | None
    recent_stations: list[SyncedStation]


class OperatorOverview(BaseModel):
    stations: StationFigures
    piles: PileFigures
    totals: Totals
    access: AccessFigures | None
    notices: NoticeBadges
    customer_inventory: CustomerInventory | None = None


def plain(value, places="0.01"):
    return str(Decimal(value).quantize(Decimal(places), rounding=ROUND_HALF_UP))


def customer_inventory(db, user) -> CustomerInventory | None:
    if user.role != "operator" or user.operator_id is None:
        return None
    source = configured_source(db, user.operator_id)
    if not source:
        return None

    scoped = station_scope(
        select(Station.id, Station.name, Station.district, Station.status, Station.synced_at)
        .where(Station.source == source),
        user,
    ).subquery()
    stations, pending = db.execute(
        select(func.count(), func.count().filter(scoped.c.status == "pending")).select_from(scoped)
    ).one()
    equipment, connectors = db.execute(
        select(func.count(distinct(Equipment.id)), func.count(Connector.id))
        .select_from(Equipment)
        .outerjoin(Connector, Connector.equipment_id == Equipment.id)
        .where(Equipment.station_id.in_(select(scoped.c.id)))
    ).one()
    last_success_at = db.scalar(
        select(func.max(SyncTask.completed_at)).where(
            SyncTask.operator_id == user.operator_id,
            SyncTask.source == source,
            SyncTask.purpose == "inventory",
            SyncTask.status == "succeeded",
        )
    )
    recent = db.execute(
        select(scoped.c.id, scoped.c.name, scoped.c.district, scoped.c.status)
        .order_by(scoped.c.synced_at.desc().nulls_last(), scoped.c.id)
        .limit(10)
    ).mappings()
    return CustomerInventory(
        stations=stations,
        pending_stations=pending,
        equipment=equipment,
        connectors=connectors,
        last_success_at=last_success_at,
        recent_stations=[SyncedStation.model_validate(row) for row in recent],
    )


def report(db, user):
    granted = permissions(db, user)
    scoped = station_scope(select(Station.id, Station.operator_id), user)
    stations = list(
        db.execute(station_scope(select(Station.id, Station.station_type, Station.status), user))
    )
    accessed = [(sid, kind) for sid, kind, status in stations if status in ACCESSED]
    accessed_ids = [sid for sid, _ in accessed]
    starred = None
    if "ratings.read" in granted:
        status_of = {sid: status for sid, _, status in stations}
        ratings = rating_results.latest_by_station(db, status_of.keys())
        starred = sum(
            1
            for sid, item in ratings.items()
            if rating_results.effective(item, station_status=status_of[sid])["effective_stars"]
        )

    def owned(model):
        return tuple_(model.station_id, model.operator_id).in_(scoped)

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
            ).where(owned(ChargingOrder), ChargingOrder.status == "completed")
        ).one()
        totals = {
            "charge_count": count,
            "energy_kwh": plain(kwh) if kwh is not None else None,
            "duration_hours": plain(Decimal(seconds) / 3600, "0.1")
            if seconds is not None
            else None,
        }
    subsidy = None
    if "subsidy.read" in granted:
        amount = db.scalar(
            select(func.sum(SubsidyClaim.adjusted_amount)).where(
                owned(SubsidyClaim),
                SubsidyClaim.status.in_(["approved", "disbursed"]),
            )
        )
        subsidy = plain(amount) if amount is not None else None
    access = None
    if "applications.read" in granted:
        applied = select(StationApplication.station_id).where(
            owned(StationApplication),
            StationApplication.kind == "access",
            StationApplication.status != "draft",
        )
        applications = db.scalar(select(func.count(distinct(applied.subquery().c.station_id))))
        approved = db.scalar(
            select(func.count(distinct(StationApplication.station_id))).where(
                owned(StationApplication),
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
                owned(StationApplication),
                ApprovalAction.action.in_(["approve", "reject"]),
                ApprovalAction.created_at >= since,
            )
        )
    if "inspections.read" in granted:
        notices["inspections"] = db.scalar(
            select(func.count(InspectionTask.id)).where(
                owned(InspectionTask),
                InspectionTask.status.in_(["assigned", "returned"]),
            )
        )
    if "hazards.read" in granted:
        notices["hazards"] = db.scalar(
            select(func.count(HazardCase.id)).where(
                owned(HazardCase), HazardCase.status == "tracking"
            )
        )
    return OperatorOverview(
        stations={
            "accessed": len(accessed),
            "starred": starred,
            "charging": sum(1 for _, kind in accessed if kind == "charging"),
            "swapping": sum(1 for _, kind in accessed if kind == "swapping"),
        },
        piles={
            "total": sum(piles.values()),
            "dc": piles.get("dc", 0),
            "ac": piles.get("ac", 0),
        },
        totals={**totals, "subsidy_yuan": subsidy},
        access=access,
        notices=notices,
        customer_inventory=customer_inventory(db, user) if "stations.read" in granted else None,
    )
