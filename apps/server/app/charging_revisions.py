"""Operator-facing, non-secret version and review trail."""

from datetime import datetime

from pydantic import BaseModel
from sqlalchemy import select

from app.models import Audit


class ConfigEvent(BaseModel):
    version: int
    action: str
    created_at: datetime
    fields: list[str]
    note: str | None


def config_events(db, operator_id: int, prefix: str) -> list[ConfigEvent]:
    records = db.scalars(
        select(Audit)
        .where(
            Audit.object_id == operator_id,
            Audit.action.startswith(prefix + ".", autoescape=True),
        )
        .order_by(Audit.id.desc())
        .limit(30)
    )
    return [
        ConfigEvent(
            version=row.detail["version"],
            action=row.action.split(".", 1)[1],
            created_at=row.created_at,
            fields=row.detail.get("fields", []),
            note=row.detail.get("note"),
        )
        for row in records
        if isinstance(row.detail.get("version"), int)
    ]
