from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import select

from app import geography
from app.authorization import require
from app.dependencies import SnapshotActor
from app.enrollment import DISTRICTS
from app.location import TYPES
from app.map_export import csv_response
from app.models import Audit, StationApplication
from app.query_contracts import MapOptions, MapResponse, MapStationPage
from app.reporting import SnapshotDB
from app.scopes import station_scope
from app.station_metadata import OPTIONS

router = APIRouter(prefix="/api/v1/map", tags=["map"])


def filters(
    q: str = Query("", max_length=150),
    district: str = Query("", max_length=50),
    operator_id: Annotated[int | None, Query(ge=1, le=2147483647)] = None,
    station_type: str = "",
    status: str = "",
    usage_type: str = "",
    construction_site: str = "",
    site_state: str = "",
    source_sync_state: str = "",
    runtime_state: str = "",
    operation_state: str = "",
    access_state: Literal["", "connected"] = "",
    min_power: Annotated[Decimal | None, Query(ge=0, le=9999999999)] = None,
    max_power: Annotated[Decimal | None, Query(ge=0, le=9999999999)] = None,
    stars: int | None = Query(None, ge=0, le=5),
):
    for key, value in {
        "usage_type": usage_type,
        "construction_site": construction_site,
        "site_state": site_state,
        "source_sync_state": source_sync_state,
    }.items():
        if value and value not in OPTIONS[key]:
            raise HTTPException(422, "不支持的场站分类")
    if station_type and station_type not in TYPES:
        raise HTTPException(422, "不支持的场站类型")
    if runtime_state and runtime_state not in geography.RUNTIME:
        raise HTTPException(422, "不支持的运行快照状态")
    if operation_state and operation_state not in geography.OPERATION_STATES:
        raise HTTPException(422, "不支持的运营状态")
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
        "station_type": station_type,
        "status": status,
        "runtime_state": runtime_state,
        "operation_state": operation_state,
        "access_state": access_state,
        "usage_type": usage_type,
        "construction_site": construction_site,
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
    return {
        "items": items,
        "active_applications": active,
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
