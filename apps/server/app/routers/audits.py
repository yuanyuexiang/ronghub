"""Global audit search; expose only explicitly allowlisted structured details."""

import csv
import io
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel
from sqlalchemy import func, select

from app.audit_labels import OPERATION_TYPES, audit_labels
from app.authorization import require
from app.business_audit import STATE_FIELDS, numeric_scores
from app.contracts import AuditPage
from app.dependencies import SnapshotActor
from app.models import Audit, User
from app.reporting import SnapshotDB
from app.routers.statistics import csv_cell, csv_response
from app.scopes import require_global

router = APIRouter(tags=["audit"])
SAFE_FIELDS = STATE_FIELDS | {
    "object_type",
    "version",
    "rows",
    "source",
    "target_username",
    "must_change_password",
    "operator_id",
    "user_id",
    "role_profile_id",
    "enabled",
    "archived",
    "revision",
    "allowed_districts",
    "base_role",
    "permissions",
    "start_date",
    "end_date",
    "period",
    "district",
}


def safe_details(raw):
    if not isinstance(raw, dict):
        return {}
    result = {}
    for key, value in raw.items():
        if key == "scores" and isinstance(value, dict):
            result[key] = numeric_scores(value)
        elif (
            (
                key == "decision"
                and isinstance(value, str)
                and value in {"approve", "reject"}
                or key == "count"
                and type(value) is int
                and 1 <= value <= 100
            )
            or key == "application_year"
            and type(value) is int
            and 2000 <= value <= 9998
            or key == "mode"
            and isinstance(value, str)
            and value in {"draft", "submit"}
        ):
            result[key] = value
        elif key == "claims" and isinstance(value, list) and 1 <= len(value) <= 100:
            fields = ("id", "before_version", "after_version")
            if all(
                isinstance(row, dict)
                and all(
                    type(row.get(field)) is int and 1 <= row[field] <= 2147483647
                    for field in fields
                )
                for row in value
            ):
                result[key] = [{field: row[field] for field in fields} for row in value]
        elif key in {"before", "after", "grant_snapshot"} and isinstance(value, dict):
            result[key] = safe_details(value)
        elif key in SAFE_FIELDS and (
            value is None
            or isinstance(value, (str, bool, int, float))
            or (isinstance(value, list) and all(isinstance(v, str) for v in value))
        ):
            result[key] = value
    return result


# Historic records carry an action code but lack a source-menu snapshot.
MENU_GROUPS = {
    "accounts": (
        "账号与权限",
        ("account", "accounts", "auth", "password", "phone", "role", "roles"),
    ),
    "stations": ("场站信息管理", ("application", "applications", "station", "stations", "sync")),
    "companies": ("运营商管理", ("company", "registration", "staff_application")),
    "safety": ("智慧安全监管", ("hazard", "hazards", "inspection", "inspections")),
    "subsidies": ("补贴管理", ("subsidy", "daily-energy")),
    "ratings": ("星级评价管理", ("rating", "ratings")),
    "alerts": ("预警中心", ("alert", "alerts")),
    "statistics": ("统计分析", ("orders", "statistics")),
    "content": ("信息发布", ("article", "content")),
    "audits": ("操作日志", ("audits",)),
}
MENU_BY_PREFIX = {prefix: label for label, prefixes in MENU_GROUPS.values() for prefix in prefixes}
NOTICE = (
    "仅展示已记录并提交成功的审计事件，业务模块按动作代码归类。"
    "历史来源 IP 未留存。详情采用字段白名单。"
)


class SearchFilters(BaseModel):
    actor: Annotated[str, Query(max_length=100)] = ""
    action: Annotated[str, Query(max_length=100)] = ""
    # 操作类型: the verb after the module, e.g. "approve" in "subsidy.approve".
    verb: Annotated[str, Query(max_length=40, pattern=r"^[a-z_]*$")] = ""
    operation_type: Annotated[str, Query(max_length=40)] = ""
    menu: Annotated[str, Query(max_length=24)] = ""
    object_id: Annotated[int | None, Query(ge=1, le=2147483647)] = None
    start_at: datetime | None = None
    end_at: datetime | None = None


Filters = Annotated[SearchFilters, Depends()]


def audit_statement(user, filters: SearchFilters):
    if user.role != "regulator":
        raise HTTPException(403, "仅监管授权人员可检索操作日志")
    # Existing audit events have heterogeneous object IDs and no reliable district snapshot.
    require_global(user)
    for value in (filters.start_at, filters.end_at):
        if value is not None and value.utcoffset() is None:
            raise HTTPException(422, "日志时间必须包含时区")
    if filters.start_at and filters.end_at and filters.start_at >= filters.end_at:
        raise HTTPException(422, "结束时间须晚于开始时间")
    stmt = select(Audit, User.username).join(User, User.id == Audit.user_id)
    if filters.actor.strip():
        stmt = stmt.where(User.username == filters.actor.strip())
    if filters.action.strip():
        stmt = stmt.where(Audit.action == filters.action.strip())
    if filters.verb:
        stmt = stmt.where(func.split_part(Audit.action, ".", 2) == filters.verb)
    if filters.operation_type:
        if filters.operation_type not in OPERATION_TYPES:
            raise HTTPException(422, "请选择有效的操作类型")
        _, aliases = OPERATION_TYPES[filters.operation_type]
        last_verb = func.regexp_replace(Audit.action, r"^.*\.", "")
        stmt = stmt.where(last_verb.in_((filters.operation_type, *aliases)))
    if filters.menu:
        if filters.menu not in MENU_GROUPS:
            raise HTTPException(422, "请选择有效的业务模块")
        stmt = stmt.where(func.split_part(Audit.action, ".", 1).in_(MENU_GROUPS[filters.menu][1]))
    if filters.object_id is not None:
        stmt = stmt.where(Audit.object_id == filters.object_id)
    if filters.start_at:
        stmt = stmt.where(Audit.created_at >= filters.start_at)
    if filters.end_at:
        stmt = stmt.where(Audit.created_at < filters.end_at)
    return stmt


def audit_menu(action: str) -> str:
    return MENU_BY_PREFIX.get(action.partition(".")[0], "其他业务")


def audit_item(record, username):
    detail = safe_details(record.detail)
    menu = audit_menu(record.action)
    operation_menu, operation_type, summary = audit_labels(
        record.action, menu, record.object_id, detail
    )
    return {
        "id": record.id,
        "actor": username,
        "action": record.action,
        "menu": menu,
        "operation_menu": operation_menu,
        "operation_type": operation_type,
        "summary": summary,
        "object_id": record.object_id,
        "created_at": record.created_at.isoformat(),
        "result": "committed",
        "detail": detail,
    }


@router.get("/api/v1/audits", response_model=AuditPage)
def search(
    user: SnapshotActor,
    db: SnapshotDB,
    response: Response,
    filters: Filters,
    page: int = Query(1, ge=1, le=2147483647),
    page_size: int = Query(20, ge=1, le=100),
):
    response.headers["Cache-Control"] = "no-store"
    stmt = audit_statement(user, filters)
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = db.execute(
        stmt.order_by(Audit.created_at.desc(), Audit.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    return {
        "items": [audit_item(record, username) for record, username in rows],
        "menus": {key: label for key, (label, _) in MENU_GROUPS.items()},
        "operation_types": {key: label for key, (label, _) in OPERATION_TYPES.items()},
        "total": total,
        "page": page,
        "page_size": page_size,
        "notice": NOTICE,
    }


@router.get(
    "/api/v1/audits/export",
    response_class=Response,
    responses={200: {"content": {"text/csv": {"schema": {"type": "string", "format": "binary"}}}}},
)
def export(user: SnapshotActor, db: SnapshotDB, filters: Filters):
    require(db, user, "audits.read")
    rows = db.execute(
        audit_statement(user, filters)
        .order_by(Audit.created_at.desc(), Audit.id.desc())
        .limit(10001)
    ).all()
    if len(rows) > 10000:
        raise HTTPException(422, "操作日志超过10000条，请缩小查询范围")
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    writer.writerow(
        [
            "日志编号",
            "操作时间（带时区）",
            "操作人",
            "业务模块",
            "动作代码",
            "对象编号",
            "结果",
            "操作菜单",
            "操作类型",
            "操作内容",
        ]
    )
    for record, username in rows:
        item = audit_item(record, username)
        writer.writerow(
            [
                record.id,
                record.created_at.isoformat(),
                csv_cell(username),
                audit_menu(record.action),
                csv_cell(record.action),
                record.object_id,
                "已提交成功",
                csv_cell(item["operation_menu"]),
                csv_cell(item["operation_type"]),
                csv_cell(item["summary"]),
            ]
        )
    db.add(Audit(user_id=user.id, action="audits.export", detail={"rows": len(rows)}))
    db.commit()
    return csv_response(buffer.getvalue(), "ronghub-audit.csv")
