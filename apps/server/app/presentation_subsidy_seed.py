"""Seed device-based claims on the existing presentation stations."""

import argparse
import io
import json
import zipfile
from datetime import datetime, time, timedelta
from decimal import Decimal

from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert

from app import subsidy, subsidy_device_days, subsidy_device_scopes, subsidy_device_summary
from app.authorization import require
from app.config import settings
from app.db import SessionLocal
from app.models import (
    EnergyRecord,
    Equipment,
    RatingApplication,
    Station,
    SubsidyAttachment,
    SubsidyClaim,
    SubsidyPolicy,
    User,
    now,
)
from app.presentation_seed import SOURCE, TZ, material, measured_kwh
from app.subsidy_rules import DeviceExecutableRules

POLICY_CODE = "SC-RONGHUB-SHOWCASE-DEVICE"
HISTORY_POLICY_CODE = f"{POLICY_CODE}-HISTORY"
SCENARIOS = {
    "RH-001": "disbursed",
    "RH-002": "approved",
    "RH-007": "rejected",
    "RH-008": "submitted",
    "RH-013": "submitted",
    "RH-014": "submitted",
}
HISTORY_SCENARIOS = {
    "RH-001": "approved",
    "RH-002": "disbursed",
    "RH-007": "approved",
    "RH-008": "approved",
}


def observations(db, station, equipment, days):
    station_index = int(station.external_id.removeprefix("RH-"))
    for day in days:
        variation = Decimal((station_index * 11 + day.toordinal() * 7) % 47)
        scope_id = f"showcase-{station.external_id}-{day}"
        stamp = datetime.combine(day + timedelta(days=1), time.min, TZ)
        subsidy_device_scopes.ingest(
            db,
            SOURCE,
            station.operator_id,
            station,
            [
                {
                    "external_id": scope_id,
                    "day": day,
                    "equipment_external_ids": [unit.external_id for unit in equipment],
                    "complete": True,
                    "source_updated_at": stamp,
                }
            ],
            is_demo=True,
        )
        subsidy_device_days.ingest(
            db,
            SOURCE,
            station.operator_id,
            station,
            [
                {
                    "scope_external_id": scope_id,
                    "external_id": f"{scope_id}-{unit.external_id}",
                    "equipment_external_id": unit.external_id,
                    "day": day,
                    "equipment_name": unit.name,
                    "equipment_type": unit.equipment_type,
                    "production_date": unit.manufactured_on,
                    "power_kw": unit.power_kw,
                    "business_kind": "charging",
                    "energy_kwh": Decimal(320 - 72 * index) + variation + Decimal("0.625"),
                    "energy_complete": True,
                    "metric_basis": "calendar_day_seconds_v1",
                    "fault_observed_seconds": 86400,
                    "fault_unknown_seconds": 0,
                    "fault_seconds": [0, 432, 1080, 5184][index],
                    "offline_observed_seconds": 86400,
                    "offline_unknown_seconds": 0,
                    "offline_seconds": [216, 864, 1728, 2160][index],
                    "source_updated_at": stamp,
                }
                for index, unit in enumerate(equipment)
            ],
            is_demo=True,
        )


def station_daily_energy(db, station, start, end):
    """Add this period's station meter samples using the base dataset's source IDs."""
    index = int(station.external_id.removeprefix("RH-")) - 1
    days = [start + timedelta(days=offset) for offset in range((end - start).days + 1)]
    samples = [
        {
            "station_id": station.id,
            "source": SOURCE,
            "external_id": f"{index}-{day}",
            "day": day,
            "kwh": sum(measured_kwh(day, index, hour) for hour in range(24)),
            "eligible": True,
        }
        for day in days
    ]
    statement = (
        insert(EnergyRecord)
        .values(samples)
        .on_conflict_do_nothing(index_elements=["source", "external_id"])
    )
    db.execute(statement)


def archive_bytes(station, equipment, days):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as packet:
        packet.writestr(
            "材料说明.txt",
            f"虚构演示资料，非申报、财务或支付凭证。\n"
            f"场站：{station.name}\n周期：{days[0]} 至 {days[-1]}\n"
            "按设备日核算，超出故障率门槛的设备日不计入有效电量。\n",
        )
        packet.writestr(
            "设备清单.csv",
            "设备编码,设备名称,总功率（kW）\n"
            + "".join(f"{e.external_id},{e.name},{e.power_kw}\n" for e in equipment),
        )
    return output.getvalue()


def seed_claim(db, station, owner, regulator, policy, start, end, outcome, paths):
    existing = db.scalar(
        select(SubsidyClaim)
        .where(
            SubsidyClaim.station_id == station.id,
            SubsidyClaim.policy_id == policy.id,
            SubsidyClaim.start_date == start,
            SubsidyClaim.end_date == end,
        )
        .limit(1)
    )
    if existing:
        station_daily_energy(db, station, existing.start_date, existing.end_date)
        return {
            "id": existing.id,
            "station": station.external_id,
            "status": existing.status,
            "created": False,
        }

    days = [start + timedelta(days=i) for i in range((end - start).days + 1)]
    for capability in ("subsidy.create", "subsidy.materials", "subsidy.submit"):
        require(db, owner, capability)
    equipment = list(
        db.scalars(
            select(Equipment)
            .where(
                Equipment.station_id == station.id,
                Equipment.external_id.in_(["EVSE-01", "EVSE-02", "EVSE-03", "EVSE-04"]),
            )
            .order_by(Equipment.external_id)
        )
    )
    if len(equipment) != 4:
        raise ValueError(f"Presentation equipment mapping is incomplete for {station.external_id}")
    observations(db, station, equipment, days)
    station_daily_energy(db, station, start, end)
    claim = subsidy.create_claim(
        db,
        owner,
        station.id,
        policy.id,
        start,
        end,
        "按设备日汇总充电电量及运行状态，申请按周期末公示星级和门槛规则核定补贴。"
        "设备清单及资料说明详见附件。",
    )
    db.add(
        SubsidyAttachment(
            claim_id=claim.id,
            uploaded_by=owner.id,
            **material(
                archive_bytes(station, equipment, days),
                f"{station.external_id}-设备日补贴申请资料.zip",
                paths,
                True,
            ),
        )
    )
    db.flush()
    subsidy.act(db, owner, claim.id, "submit", claim.version, "提交设备日计量与申请资料")
    if outcome == "rejected":
        subsidy.act(
            db,
            regulator,
            claim.id,
            "reject",
            claim.version,
            "请补充设备维护记录与停机说明后重新申报",
        )
    elif outcome in {"approved", "disbursed"}:
        if outcome == "approved":
            actual = subsidy_device_summary.actuals(db, claim)
            code_to_adjust = equipment[0].external_id
            subsidy.act(
                db,
                regulator,
                claim.id,
                "adjust",
                claim.version,
                "扣除现场复核确认的测试电量对应补贴",
                device_amounts={code_to_adjust: actual[code_to_adjust] - Decimal("5.00")},
            )
        subsidy.act(
            db, regulator, claim.id, "approve", claim.version, "已核对设备明细、周期与星级系数"
        )
        if outcome == "disbursed":
            subsidy.act(
                db,
                regulator,
                claim.id,
                "record_disbursement",
                claim.version,
                "演示发放登记，未执行资金支付",
            )
    return {"id": claim.id, "station": station.external_id, "status": claim.status, "created": True}


def seed_history(db, stations, owners, regulator, current, paths):
    policy = db.scalar(
        select(SubsidyPolicy).where(
            SubsidyPolicy.code == HISTORY_POLICY_CODE, SubsidyPolicy.version == 1
        )
    )
    if policy is None:
        # Bound the first run by the source's published ratings and the current scenario.
        end = current.effective_from - timedelta(days=1)
        publication_dates = []
        for code in HISTORY_SCENARIOS:
            published = db.scalar(
                select(RatingApplication.published_at)
                .where(
                    RatingApplication.station_id == stations[code].id,
                    RatingApplication.status == "published",
                    RatingApplication.is_demo.is_(True),
                )
                .order_by(RatingApplication.published_at.desc())
                .limit(1)
            )
            if published is None:
                raise ValueError(f"Missing a published demo rating for {code}")
            publication_dates.append(published.astimezone(TZ).date())
        start = max(end - timedelta(days=9), max(publication_dates) + timedelta(days=1))
        if start > end:
            return []
        policy = SubsidyPolicy(
            code=HISTORY_POLICY_CODE,
            version=1,
            name="充电设备日补贴示例规则（历史）",
            rate=current.rate,
            effective_from=start,
            effective_to=end,
            device_rules=current.device_rules,
            is_demo=True,
        )
        db.add(policy)
        db.flush()
    start, end = policy.effective_from, policy.effective_to
    month_start = end.replace(day=1)
    periods = [(max(start, month_start), end)]
    if start < month_start:
        periods.insert(0, (start, month_start - timedelta(days=1)))
    result = []
    for first, last in periods:
        for code, outcome in HISTORY_SCENARIOS.items():
            station = stations[code]
            result.append(
                seed_claim(
                    db,
                    station,
                    owners[station.operator_id],
                    regulator,
                    policy,
                    first,
                    last,
                    outcome,
                    paths,
                )
            )
    return result


def seed(db, paths, *, include_history=False):
    if not settings.demo_mode:
        raise ValueError("Presentation seed requires DEMO_MODE=true")
    db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:name))"), {"name": POLICY_CODE})
    actors = {
        user.username: user
        for user in db.scalars(
            select(User).where(User.username.in_(("regulator", "operator_a", "operator_b")))
        )
        if user.enabled
    }
    regulator = actors.get("regulator")
    owners = {
        user.operator_id: user
        for user in actors.values()
        if user.role == "operator" and user.operator_id is not None
    }
    if not regulator or regulator.role != "regulator" or len(owners) != 2:
        raise ValueError("Three enabled presentation accounts are required")
    for capability in ("subsidy.review", "subsidy.adjust", "subsidy.disburse"):
        require(db, regulator, capability)
    stations = {
        station.external_id: station
        for station in db.scalars(
            select(Station).where(
                Station.source == SOURCE,
                Station.external_id.in_(SCENARIOS),
                Station.station_type == "charging",
                Station.status == "operating",
                Station.location_is_demo.is_(True),
                Station.operator_id.in_(owners),
            )
        )
    }
    if set(stations) != set(SCENARIOS):
        raise ValueError("Run the base presentation seed and verify its original stations")
    today = now().astimezone(TZ).date()
    end = today - timedelta(days=1)
    start = max(end.replace(day=1), end - timedelta(days=4))
    policy = db.scalar(
        select(SubsidyPolicy).where(SubsidyPolicy.code == POLICY_CODE, SubsidyPolicy.version == 1)
    )
    if policy is None:
        policy = SubsidyPolicy(
            code=POLICY_CODE,
            version=1,
            name="充电设备日补贴示例规则",
            rate=Decimal("0.12"),
            effective_from=start,
            effective_to=today + timedelta(days=365),
            is_demo=True,
            device_rules=DeviceExecutableRules(
                configuration_version=2,
                swap_rate=Decimal("0.15"),
                generation_period="day",
                star_coefficients={str(i): Decimal("0.7") + Decimal(i) / 10 for i in range(6)},
                fault_rate_below=5,
                offline_rate_below=10,
                metric_basis="calendar_day_seconds_v1",
                device_scope_basis="source_declared_station_day_v1",
                rating_reference="period_end_publication_snapshot_v1",
                rounding="HALF_UP_PER_DEVICE_DAY_THEN_COEFFICIENT_2DP",
            ).model_dump(mode="json"),
        )
        db.add(policy)
        db.flush()

    result = []
    for code, outcome in SCENARIOS.items():
        station = stations[code]
        existing = db.scalar(
            select(SubsidyClaim)
            .where(SubsidyClaim.station_id == station.id, SubsidyClaim.policy_id == policy.id)
            .limit(1)
        )
        first, last = (existing.start_date, existing.end_date) if existing else (start, end)
        result.append(
            seed_claim(
                db,
                station,
                owners[station.operator_id],
                regulator,
                policy,
                first,
                last,
                outcome,
                paths,
            )
        )
    if include_history:
        result.extend(seed_history(db, stations, owners, regulator, policy, paths))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument(
        "--include-history",
        action="store_true",
        help="Add closed historical periods ending before the current presentation policy",
    )
    args = parser.parse_args()
    if not settings.demo_mode:
        raise SystemExit("Presentation seed requires DEMO_MODE=true")
    if not args.apply:
        print(
            json.dumps(
                {
                    "planned_claims": SCENARIOS,
                    "historical_stations": HISTORY_SCENARIOS if args.include_history else {},
                    "applied": False,
                }
            )
        )
        return
    paths = []
    try:
        with SessionLocal.begin() as db:
            result = seed(db, paths, include_history=args.include_history)
    except BaseException:
        for path in paths:
            path.unlink(missing_ok=True)
        raise
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
