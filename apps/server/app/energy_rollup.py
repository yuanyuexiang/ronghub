"""Display totals prefer independent station readings to derived order data for the same day."""

from sqlalchemy import and_, exists, or_
from sqlalchemy.orm import aliased

from app.models import EnergyRecord

ORDER_PREFIX = "orders-"


def order_derived(model=EnergyRecord):
    return model.source.startswith(ORDER_PREFIX)


def eligible_for_total():
    independent = aliased(EnergyRecord)
    has_meter = exists().where(
        independent.station_id == EnergyRecord.station_id,
        independent.day == EnergyRecord.day,
        independent.eligible.is_(True),
        ~order_derived(independent),
    )
    return and_(EnergyRecord.eligible.is_(True), or_(~order_derived(), ~has_meter))
