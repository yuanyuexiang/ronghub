"""Per-device totals of a claim's frozen device-day lines (prototype agcD3RUmq 设备运行明细).

The calculated amount is the device's eligible line amounts; the default actual amount
applies the claim's frozen star coefficient. A reviewer's per-device amount replaces the
default once recorded.
"""

from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import select

from app.models import SubsidyDeviceAdjustment, SubsidyDeviceLine

CENT = Decimal("0.01")


def money(value):
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def latest_adjustments(db, claim_id):
    rows = db.execute(
        select(SubsidyDeviceAdjustment.equipment_code, SubsidyDeviceAdjustment.amount)
        .where(SubsidyDeviceAdjustment.claim_id == claim_id)
        .order_by(SubsidyDeviceAdjustment.id)
    )
    return {code: amount for code, amount in rows}


def summarize(db, claim):
    calculation = claim.snapshot["device_calculation"]
    coefficient = Decimal(calculation["star_coefficient"])
    totals = {}
    lines = db.scalars(
        select(SubsidyDeviceLine.snapshot).where(SubsidyDeviceLine.claim_id == claim.id)
    )
    for line in lines:
        source = line["source"]
        row = totals.setdefault(
            source["equipment_external_id"],
            {
                "name": source.get("equipment_name"),
                "type": source.get("equipment_type", "unknown"),
                "power": source.get("power_kw"),
                "produced": source.get("production_date"),
                "days": 0,
                "eligible": 0,
                "kwh": Decimal(0),
                "amount": Decimal(0),
                "measured": {"fault": [0, 0], "offline": [0, 0]},
            },
        )
        row["days"] += 1
        row["kwh"] += Decimal(str(source.get("energy_kwh") or 0))
        if line.get("eligible"):
            row["eligible"] += 1
            row["amount"] += Decimal(str(line["amount"]))
        for axis in ("fault", "offline"):
            observed = source.get(axis + "_observed_seconds")
            unknown = source.get(axis + "_unknown_seconds")
            affected = source.get(axis + "_seconds")
            if (
                source.get("metric_basis") == "calendar_day_seconds_v1"
                and observed is not None
                and Decimal(str(observed)) == 86400
                and unknown is not None
                and Decimal(str(unknown)) == 0
                and affected is not None
            ):
                # Frozen Decimal fields are serialized as strings in JSON.
                row["measured"][axis][0] += Decimal(str(affected))
                row["measured"][axis][1] += 86400
    adjusted = latest_adjustments(db, claim.id)

    def pct(pair):
        if not pair[1]:
            return None
        return str((pair[0] * 100 / pair[1]).quantize(CENT))

    items = []
    for code, row in sorted(totals.items()):
        calculated = money(row["amount"])
        default = money(calculated * coefficient)
        items.append(
            {
                "equipment_code": code,
                "name": row["name"],
                "equipment_type": row["type"],
                "power_kw": row["power"],
                "production_date": row["produced"],
                "days": row["days"],
                "eligible_days": row["eligible"],
                "kwh": str(row["kwh"]),
                "fault_pct": pct(row["measured"]["fault"]),
                "offline_pct": pct(row["measured"]["offline"]),
                "calculated_amount": str(calculated),
                "actual_amount": str(adjusted.get(code, default)),
                "adjusted": code in adjusted,
            }
        )
    return {
        "stars": calculation["rating"]["stars"],
        "star_coefficient": calculation["star_coefficient"],
        "items": items,
    }


def actuals(db, claim):
    return {
        item["equipment_code"]: Decimal(item["actual_amount"])
        for item in summarize(db, claim)["items"]
    }
