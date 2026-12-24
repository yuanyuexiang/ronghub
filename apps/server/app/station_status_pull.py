"""Poll authorized connector snapshots without disturbing newer push observations."""

from dataclasses import dataclass, field
from datetime import datetime
from itertools import batched

import httpx
from sqlalchemy import select

from app.charging_interfaces import sync_config
from app.charging_push_data import CONNECTOR_STATES, ConnectorStatus
from app.config import ChargingIntegration
from app.connector_freshness import is_stale
from app.customer_charging import ChargingClient, ChargingSyncError
from app.db import SessionLocal
from app.models import Connector, Equipment, Station, now


@dataclass
class StatusPull:
    source: str
    operator_id: int
    # StationID -> district, ConnectorID -> (StationID, local connector id).
    stations: dict[str, str] = field(default_factory=dict)
    connectors: dict[str, tuple[str, int]] = field(default_factory=dict)
    observations: dict[str, tuple[str, datetime]] = field(default_factory=dict)
    excluded: int = 0


def _scope(config: ChargingIntegration):
    return (
        Station.operator_id == config.local_operator_id,
        Station.source == config.source,
        Station.district.in_(set(config.area_codes.values())),
        Station.source_sync_state != "removed",
    )


def _inventory(db, config: ChargingIntegration) -> StatusPull:
    result = StatusPull(config.source, config.local_operator_id)
    stmt = (
        select(Station.external_id, Station.district, Connector.external_id, Connector.id)
        .select_from(Station)
        .outerjoin(Equipment, Equipment.station_id == Station.id)
        .outerjoin(Connector, Connector.equipment_id == Equipment.id)
        .where(*_scope(config))
        .order_by(Station.id)
    )
    for station, district, gun, connector_id in db.execute(stmt):
        result.stations[station] = district
        if gun is not None:
            if gun in result.connectors:
                raise ChargingSyncError("identity")
            result.connectors[gun] = (station, connector_id)
    return result


def _parse_batch(config: ChargingIntegration, result: StatusPull, requested, payload: dict):
    code = payload.get("SuccStat", 0)
    if type(code) is not int or code != 0:
        denied = payload.get("FailReasonMsg") == "企业未授权"
        raise ChargingSyncError("station_access" if denied else "payload")
    rows = payload.get("StationStatusInfos")
    if not isinstance(rows, list):
        raise ChargingSyncError("payload")
    seen = set()
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("StationID"), str):
            raise ChargingSyncError("payload")
        station = row["StationID"]
        if "AreaCode" in row and not isinstance(row["AreaCode"], str):
            raise ChargingSyncError("payload")
        if (
            station not in requested
            or row.get("OperatorID", config.upstream_operator_id) != config.upstream_operator_id
            or row.get("CountryCode", "CN") != "CN"
            or (
                "AreaCode" in row
                and config.area_codes.get(row["AreaCode"]) != result.stations[station]
            )
        ):
            result.excluded += 1
            continue
        guns = row.get("ConnectorStatusInfos")
        if station in seen or not isinstance(guns, list):
            raise ChargingSyncError("payload")
        seen.add(station)
        for entry in guns:
            if not isinstance(entry, dict) or not isinstance(entry.get("ConnectorID"), str):
                raise ChargingSyncError("payload")
            gun = entry["ConnectorID"]
            if (
                gun not in result.connectors
                or result.connectors[gun][0] != station
                or entry.get("StationID", station) != station
                or entry.get("OperatorID", config.upstream_operator_id)
                != config.upstream_operator_id
            ):
                result.excluded += 1
                continue
            if (
                gun in result.observations
                or type(entry.get("Status")) is not int
                or type(entry.get("Time_stamp")) is not int
            ):
                raise ChargingSyncError("payload")
            try:
                sample = ConnectorStatus.model_validate(entry)
                observed = sample.observed_at()
            except ValueError:
                raise ChargingSyncError("payload") from None
            result.observations[gun] = CONNECTOR_STATES[sample.Status], observed


def fetch_customer_status(source: str, operator_id: int, config_version: int | None) -> StatusPull:
    with SessionLocal() as db:
        config = sync_config(db, operator_id, source, "status", config_version)
        if not config:
            raise ChargingSyncError("binding")
        result = _inventory(db, config)
    # No database connection or row lock is held while waiting for the provider.
    if result.stations:
        with httpx.Client(timeout=10, follow_redirects=False, trust_env=False) as http:
            client = ChargingClient(config, http)
            for batch in batched(result.stations, 50):
                payload = client.query("query_station_status", {"StationIDs": list(batch)})
                _parse_batch(config, result, batch, payload)
    return result


def import_customer_status(db, config: ChargingIntegration, result: StatusPull) -> dict[str, int]:
    """Run after the worker rechecks the lease and config under the operator lock."""
    if result.source != config.source or result.operator_id != config.local_operator_id:
        raise ChargingSyncError("binding")
    changed = stale = received = 0
    at = now()
    stmt = (
        select(Station.external_id, Station.district, Connector)
        .select_from(Station)
        .join(Equipment, Equipment.station_id == Station.id)
        .join(Connector, Connector.equipment_id == Equipment.id)
        .where(*_scope(config))
        .order_by(Station.id, Equipment.id, Connector.id)
        .with_for_update(of=Connector)
    )
    targets = db.execute(stmt) if result.observations else ()
    for station, district, connector in targets:
        gun = connector.external_id
        if (
            result.stations.get(station) != district
            or result.connectors.get(gun) != (station, connector.id)
            or gun not in result.observations
        ):
            continue
        status, observed = result.observations[gun]
        received += 1
        stale += int(is_stale(status, observed, at))
        if connector.source_observed_at and observed <= connector.source_observed_at:
            continue
        # Keep the real sample time even for expired readings. Read models apply
        # freshness on every query; an omitted gun never erases a newer push.
        connector.status = status
        connector.source_observed_at = observed
        changed += 1
    return {
        "stations": len(result.stations),
        "connectors": len(result.connectors),
        "received": received,
        "changed": changed,
        "stale": stale,
        "missing": len(result.connectors) - received,
        "excluded": result.excluded + len(result.observations) - received,
    }
