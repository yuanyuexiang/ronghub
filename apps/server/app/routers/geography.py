from decimal import Decimal
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import FileResponse
from sqlalchemy import select

from app import geography
from app.authorization import require
from app.config import settings
from app.dependencies import SnapshotActor
from app.enrollment import DISTRICTS
from app.location import TYPES
from app.map_export import csv_response
from app.material_contracts import binary_responses
from app.models import Attachment, Audit, StationApplication
from app.query_contracts import MapOptions, MapResponse, MapStationPage
from app.reporting import SnapshotDB
from app.scopes import station_scope
from app.station_metadata import OPTIONS

router = APIRouter(prefix="/api/v1/map", tags=["map"])


def choices(value: str, allowed, message: str) -> tuple[str, ...]:
    items = tuple(dict.fromkeys(item for item in value.split(",") if item))
    if any(item not in allowed for item in items):
        raise HTTPException(422, message)
    return items


def filters(
    q: str = Query("", max_length=150),
    district: str = Query("", max_length=50),
    operator_id: Annotated[int | None, Query(ge=1, le=2147483647)] = None,
    station_type: str = Query("", max_length=100),
    status: str = "",
    usage_type: str = Query("", max_length=200),
    construction_site: str = Query("", max_length=300),
    site_state: str = "",
    source_sync_state: str = "",
    runtime_state: str = "",
    operation_state: str = Query("", max_length=100),
    access_state: Literal["", "connected"] = "",
    min_power: Annotated[Decimal | None, Query(ge=0, le=9999999999)] = None,
    max_power: Annotated[Decimal | None, Query(ge=0, le=9999999999)] = None,
    stars: int | None = Query(None, ge=0, le=5),
):
    for key, value in {
        "site_state": site_state,
        "source_sync_state": source_sync_state,
    }.items():
        if value and value not in OPTIONS[key]:
            raise HTTPException(422, "不支持的场站分类")
    # The prototype offers these three as multi-select; a comma list of
    # allowed values (or one value) filters with IN.
    usage_types = choices(usage_type, OPTIONS["usage_type"], "不支持的场站分类")
    construction_sites = choices(
        construction_site, OPTIONS["construction_site"], "不支持的场站分类"
    )
    station_types = choices(station_type, TYPES, "不支持的场站类型")
    if runtime_state and runtime_state not in geography.RUNTIME:
        raise HTTPException(422, "不支持的运行快照状态")
    operation_states = choices(operation_state, geography.OPERATION_STATES, "不支持的运营状态")
    if status and status not in {
        "pending",
        "access_approved",
        "accepted",
        "operating",
        "decommissioned",
    }:
        raise HTTPException(422, "不支持的业务状态")
    if min_power is not None and max_power is not None and min_power > max_power:
        raise HTTPException(422, "最小功率不能大于最大功率")
    return {
        "q": q,
        "district": district,
        "operator_id": operator_id,
        "station_type": station_types,
        "status": status,
        "runtime_state": runtime_state,
        "operation_state": operation_states,
        "access_state": access_state,
        "usage_type": usage_types,
        "construction_site": construction_sites,
        "site_state": site_state,
        "source_sync_state": source_sync_state,
        "min_power": min_power,
        "max_power": max_power,
        "stars": stars,
    }


def bounds(
    west: float = Query(-180, ge=-180, le=180),
    south: float = Query(-85, ge=-85, le=85),
    east: float = Query(180, ge=-180, le=180),
    north: float = Query(85, ge=-85, le=85),
):
    if west >= east or south >= north:
        raise HTTPException(422, "地图视窗范围不正确，请缩放到单一经度区间")
    return west, south, east, north


Filters = Annotated[dict, Depends(filters)]
Bounds = Annotated[tuple, Depends(bounds)]


@router.get("", response_model=MapResponse)
def points(
    user: SnapshotActor,
    db: SnapshotDB,
    response: Response,
    filters: Filters,
    bounds: Bounds,
    zoom: int = Query(11, ge=1, le=19),
    limit: int = Query(500, ge=1, le=500),
    include_overview: bool = False,
):
    response.headers["Cache-Control"] = "no-store"
    return geography.points(db, user, filters, bounds, zoom, limit, include_overview)


@router.get("/stations", response_model=MapStationPage)
def stations(
    user: SnapshotActor,
    db: SnapshotDB,
    response: Response,
    filters: Filters,
    bounds: Bounds,
    location: str = "view",
    page: int = Query(1, ge=1, le=2147483647),
    page_size: int = Query(20, ge=1, le=100),
    include_application_state: bool = False,
):
    response.headers["Cache-Control"] = "no-store"
    stmt = geography.list_query(db, user, filters, bounds, location)
    total = geography.count(db, stmt)
    rows = db.execute(
        stmt.order_by(geography.Station.id).offset((page - 1) * page_size).limit(page_size)
    ).all()
    items = [geography.output(row) for row in rows]
    active = {}
    if include_application_state and user.role == "operator":
        require(db, user, "applications.read")
        for sid, kind, status in db.execute(
            select(
                StationApplication.station_id, StationApplication.kind, StationApplication.status
            )
            .where(
                StationApplication.station_id.in_([item["id"] for item in items]),
                StationApplication.operator_id == user.operator_id,
                StationApplication.status.in_(["draft", "submitted", "rejected"]),
            )
            .order_by(StationApplication.id.desc())
        ):
            active.setdefault(sid, {"kind": kind, "status": status})
    pending = {}
    if include_application_state and user.role != "operator":
        # Staff see which review kinds wait on each listed station, so a row can open
        # that application directly; listed stations are already in the caller's scope.
        require(db, user, "applications.read")
        for sid, kind in db.execute(
            select(StationApplication.station_id, StationApplication.kind)
            .where(
                StationApplication.station_id.in_([item["id"] for item in items]),
                StationApplication.status == "submitted",
            )
            .distinct()
        ):
            pending.setdefault(sid, []).append(kind)
    return {
        "items": items,
        "active_applications": active,
        "pending_reviews": {sid: sorted(kinds) for sid, kinds in pending.items()},
        "total": total,
        "page": page,
        "page_size": page_size,
    }


@router.get(
    "/export",
    response_class=Response,
    responses={200: {"content": {"text/csv": {"schema": {"type": "string", "format": "binary"}}}}},
)
def export(
    user: SnapshotActor, db: SnapshotDB, filters: Filters, bounds: Bounds, location: str = "view"
):
    require(db, user, "stations.read")
    stmt = geography.list_query(db, user, filters, bounds, location)
    rows = db.execute(stmt.order_by(geography.Station.id).limit(10001)).all()
    if len(rows) > 10000:
        raise HTTPException(422, "场站超过10000条，请缩小筛选范围；未导出部分结果")
    result = csv_response([geography.output(row) for row in rows])
    db.add(
        Audit(
            user_id=user.id,
            action="stations.export",
            detail={
                "rows": len(rows),
                "location": location,
                "bounds": list(bounds),
                "filter_fields": sorted(
                    key for key, value in filters.items() if value is not None and value != ""
                ),
            },
        )
    )
    db.commit()
    return result


@router.get("/options", response_model=MapOptions)
def options(user: SnapshotActor, db: SnapshotDB, response: Response):
    response.headers["Cache-Control"] = "no-store"
    existing = db.scalars(station_scope(select(geography.Station.district).distinct(), user))
    allowed = user.allowed_districts
    districts = list(
        dict.fromkeys([*(DISTRICTS if allowed is None else allowed), *sorted(existing)])
    )
    return {
        "classifications": OPTIONS,
        "districts": [district for district in districts if district],
    }


# Prototype map cards show a site photo taken from the access or acceptance
# filing (实景照片 / 场站平面布置图、现场照片). Only submitted material counts.
PHOTO_CATEGORIES = ("site_photos", "site_layout_photos")
PHOTO_TYPES = ("image/png", "image/jpeg")


@router.get(
    "/stations/{station_id}/photo",
    response_class=FileResponse,
    responses=binary_responses(*PHOTO_TYPES),
)
def station_photo(station_id: int, user: SnapshotActor, db: SnapshotDB):
    visible = db.scalar(
        station_scope(select(geography.Station.id), user).where(geography.Station.id == station_id)
    )
    if visible is None:
        raise HTTPException(404, "场站不存在")
    photo = db.scalar(
        select(Attachment)
        .join(StationApplication, StationApplication.id == Attachment.application_id)
        .where(
            StationApplication.station_id == station_id,
            StationApplication.status.in_(["submitted", "approved"]),
            Attachment.active,
            Attachment.category.in_(PHOTO_CATEGORIES),
            Attachment.content_type.in_(PHOTO_TYPES),
        )
        .order_by(
            (StationApplication.status == "approved").desc(),
            Attachment.created_at.desc(),
            Attachment.id.desc(),
        )
        .limit(1)
    )
    path = Path(settings.storage_path).resolve() / photo.storage_key if photo else None
    if path is None or not path.is_file():
        raise HTTPException(404, "暂无场站照片")
    return FileResponse(
        path,
        media_type=photo.content_type,
        headers={"Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff"},
    )
