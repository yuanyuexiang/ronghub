import csv
import io
from datetime import date
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response

from app import statistics, statistics_views
from app.dependencies import SnapshotActor
from app.models import Audit
from app.query_contracts import EnergyStatistics
from app.reporting import SnapshotDB

router = APIRouter(prefix="/api/v1/statistics", tags=["statistics"])


@router.get("", response_model=EnergyStatistics)
def report(
    start_date: date,
    end_date: date,
    user: SnapshotActor,
    db: SnapshotDB,
    response: Response,
    district: str = "",
    operator_id: int | None = Query(None, ge=1, le=2147483647),
    granularity: str = "day",
    dimension: str = "station",
):
    response.headers["Cache-Control"] = "no-store"
    return statistics.report(
        db, user, start_date, end_date, district, operator_id, granularity, dimension
    )


def csv_cell(value):
    text = str(value) if value is not None else "暂无数据"
    # CSV quoted fields alone do not prevent spreadsheet formula execution.
    return "'" + text if text.lstrip().startswith(("=", "+", "-", "@", "\t", "\r", "\n")) else text


def csv_response(body, filename):
    return Response(
        "\ufeff" + body,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.get(
    "/export",
    response_class=Response,
    responses={200: {"content": {"text/csv": {"schema": {"type": "string"}}}}},
)
def export(
    start_date: date,
    end_date: date,
    user: SnapshotActor,
    db: SnapshotDB,
    district: str = "",
    operator_id: int | None = Query(None, ge=1, le=2147483647),
):
    if user.role not in {"regulator", "operator"}:
        raise HTTPException(403, "当前角色无权导出电量明细")
    data = EnergyStatistics.model_validate(
        statistics.report(db, user, start_date, end_date, district, operator_id)
    ).model_dump()
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(
        ["场站ID", "场站名称", "区域", "运营商", "开始日期", "结束日期", "观测电量kWh", "口径"]
    )
    for s in data["ranking"]:
        writer.writerow(
            [
                csv_cell(v)
                for v in [
                    s["id"],
                    s["name"],
                    s["district"],
                    s["operator"],
                    start_date,
                    end_date,
                    s["kwh"],
                    "演示观测记录，非结算数据",
                ]
            ]
        )
    result = csv_response(buffer.getvalue(), "ronghub-energy.csv")
    db.add(
        Audit(
            user_id=user.id,
            action="statistics.export",
            detail={
                "start_date": str(start_date),
                "end_date": str(end_date),
                "district": district,
                "operator_id": operator_id,
                "stations": len(data["ranking"]),
            },
        )
    )
    db.commit()
    return result


@router.get(
    "/analysis/export",
    response_class=Response,
    responses={200: {"content": {"text/csv": {"schema": {"type": "string"}}}}},
)
def export_analysis(
    start_date: date,
    end_date: date,
    user: SnapshotActor,
    db: SnapshotDB,
    district: str = "",
    operator_id: int | None = Query(None, ge=1, le=2147483647),
    granularity: str = "month",
    dimension: str = "station",
    layout: Literal["period", "ranking", "construction"] = "period",
):
    if user.role not in {"regulator", "operator"}:
        raise HTTPException(403, "当前角色无权导出电量分析")
    data = EnergyStatistics.model_validate(
        statistics.report(
            db, user, start_date, end_date, district, operator_id, granularity, dimension
        )
    ).model_dump()
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    if layout == "construction":
        if dimension not in {"district", "operator"}:
            raise HTTPException(422, "建站统计请选择区域或运营商维度")
        rankings = sorted(data["dimension_ranking"], key=lambda row: -row["station_count"])
        writer.writerow(
            [
                "排名",
                "区域名称" if dimension == "district" else "运营商名称",
                "场站数",
                "总功率（kW）",
                "场站数同比",
                "场站数环比",
                "总功率同比",
                "总功率环比",
            ]
        )
        for index, row in enumerate(rankings, 1):
            writer.writerow(
                [
                    csv_cell(value)
                    for value in [index, row["name"], row["station_count"], row["power_kw"]]
                ]
                + ["暂无历史数据"] * 4
            )
        filename = "ronghub-construction-statistics.csv"
    elif layout == "ranking":
        rankings = data["dimension_ranking"]
        if len(rankings) > 10000:
            raise HTTPException(422, "统计分组超过10000条，请缩小查询范围")
        writer.writerow(
            [
                "排名",
                "统计维度",
                "名称",
                "观测电量kWh",
                "当前场站数",
                "当前接口数",
                "台账额定功率kW",
                "开始日期",
                "结束日期",
                "口径",
            ]
        )
        for index, row in enumerate(rankings, 1):
            writer.writerow(
                [
                    csv_cell(value)
                    for value in [
                        index if row["kwh"] is not None else None,
                        dimension,
                        row["name"],
                        row["kwh"],
                        row["station_count"],
                        row["connectors"],
                        row["power_kw"],
                        start_date,
                        end_date,
                        data["basis"],
                    ]
                ]
            )
        filename = "ronghub-energy-ranking.csv"
    else:
        writer.writerow(
            [
                "周期",
                "开始日期",
                "结束日期",
                "观测电量kWh",
                "有记录场站日",
                "应有场站日",
                "观测同比%",
                "同比不可用原因",
                "观测环比%",
                "环比不可用原因",
                "口径",
            ]
        )
        for period in data["timeline"]:
            yoy = period["comparisons"]["year_over_year"]
            pop = period["comparisons"]["period_over_period"]
            writer.writerow(
                [
                    csv_cell(v)
                    for v in [
                        period["period"],
                        period["start_date"],
                        period["end_date"],
                        period["kwh"],
                        period["station_days"],
                        period["expected_station_days"],
                        yoy["observed_change_percent"],
                        yoy["unavailable_reason"] or "",
                        pop["observed_change_percent"],
                        pop["unavailable_reason"] or "",
                        data["basis"],
                    ]
                ]
            )
        filename = "ronghub-energy-analysis.csv"
    result = csv_response(buffer.getvalue(), filename)
    db.add(
        Audit(
            user_id=user.id,
            action="statistics.export",
            detail={
                "kind": {
                    "construction": "construction_statistics",
                    "ranking": "energy_ranking",
                    "period": "period_analysis",
                }[layout],
                "start_date": str(start_date),
                "end_date": str(end_date),
                "district": district,
                "operator_id": operator_id,
                "granularity": granularity,
                "dimension": dimension,
            },
        )
    )
    db.commit()
    return result


@router.get("/construction", response_model=statistics_views.ConstructionReport)
def construction(
    user: SnapshotActor,
    db: SnapshotDB,
    response: Response,
    period_date: date,
    dimension: Literal["district", "operator"] = "district",
    granularity: Literal["month", "year"] = "month",
    district: str = Query("", max_length=50),
    operator_id: int | None = Query(None, ge=1, le=2147483647),
):
    """Prototype UcZqdnYOi / F7sKSE-r8 建站统计 with 环比 and 同比."""
    response.headers["Cache-Control"] = "no-store"
    return statistics_views.construction(
        db, user, dimension, granularity, period_date, district, operator_id
    )


@router.get("/utilization", response_model=statistics_views.UtilizationReport)
def utilization(
    user: SnapshotActor,
    db: SnapshotDB,
    response: Response,
    start_date: date,
    end_date: date,
    granularity: Literal["week", "month", "year"] = "month",
    district: str = Query("", max_length=50),
    operator_id: int | None = Query(None, ge=1, le=2147483647),
    station_id: int | None = Query(None, ge=1, le=2147483647),
):
    """Prototype 5V43GjU5J 利用率统计."""
    response.headers["Cache-Control"] = "no-store"
    return statistics_views.utilization(
        db, user, granularity, start_date, end_date, district, operator_id, station_id
    )


@router.get("/hourly", response_model=statistics_views.HourlyReport)
def hourly(
    user: SnapshotActor,
    db: SnapshotDB,
    response: Response,
    start_date: date,
    end_date: date,
    district: str = Query("", max_length=50),
    operator_id: int | None = Query(None, ge=1, le=2147483647),
    station_id: int | None = Query(None, ge=1, le=2147483647),
):
    """Prototype LBxMmsc6o 充电时段统计."""
    response.headers["Cache-Control"] = "no-store"
    return statistics_views.hourly(
        db, user, start_date, end_date, district, operator_id, station_id
    )
