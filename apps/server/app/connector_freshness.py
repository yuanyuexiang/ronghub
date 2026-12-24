"""Keep the original observation for ordering, expire only the displayed state."""

from datetime import datetime, timedelta

from sqlalchemy import case

from app.config import settings
from app.models import Connector, now


def is_stale(status: str, observed_at: datetime, at: datetime) -> bool:
    minutes = (
        settings.charging_stale_minutes
        if status == "charging"
        else settings.connector_stale_minutes
    )
    return observed_at < at - timedelta(minutes=minutes)


def effective_status(row, at=None):
    if row.source_observed_at and is_stale(row.status, row.source_observed_at, at or now()):
        return "unknown"
    return row.status


def stale_expression(at):
    cutoff = case(
        (Connector.status == "charging", at - timedelta(minutes=settings.charging_stale_minutes)),
        else_=at - timedelta(minutes=settings.connector_stale_minutes),
    )
    return Connector.source_observed_at < cutoff


def displayed_status(at=None):
    # Null timestamps are also used for legacy and demo snapshots.
    return case((stale_expression(at or now()), "unknown"), else_=Connector.status)
