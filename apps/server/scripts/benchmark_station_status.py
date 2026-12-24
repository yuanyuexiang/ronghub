"""Replay a synthetic status round in an empty, migrated local test database.

From apps/server, explicitly set DATABASE_URL and DEMO_MODE=true, then run
python -m scripts.benchmark_station_status --stations 500 --equipment 16000 --connectors 27000

Measures the parser, transactional writes and quality query, excluding provider I/O,
wire encryption, worker scheduling, concurrency and commit latency.
"""

import argparse
import json
import os
from itertools import batched
from time import perf_counter

from sqlalchemy import func, insert, select
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError


def local_database() -> str:
    url = os.environ.get("DATABASE_URL")
    if not url or os.environ.get("DEMO_MODE", "").lower() != "true":
        raise SystemExit("Explicit DEMO_MODE=true and DATABASE_URL are required.")
    try:
        parsed = make_url(url)
    except (ArgumentError, ValueError):
        raise SystemExit("Invalid DATABASE_URL.") from None
    host = parsed.query.get("host", parsed.host)
    if (
        parsed.drivername != "postgresql+psycopg"
        or not parsed.database
        or parsed.database in {"postgres", "template0", "template1", "ronghub"}
        or not isinstance(host, str)
        or not (host in {"127.0.0.1", "localhost", "::1"} or host.startswith("/"))
        or "," in host
        or (parsed.host and "host" in parsed.query)
        or set(parsed.query) - {"host", "port"}
        or os.environ.get("PGHOSTADDR")
        or os.environ.get("PGSERVICE")
    ):
        raise SystemExit("Use an isolated local PostgreSQL test database.")
    return parsed.database


def seed(db, config, counts):
    from app.models import Connector, Equipment, Operator, Station

    # Explicit synthetic IDs keep PostgreSQL's non-transactional sequences untouched.
    db.add(Operator(id=config.local_operator_id, name="合成状态测试运营商"))
    db.flush()
    for batch in batched(range(counts.stations), 1000):
        db.execute(
            insert(Station),
            [
                {
                    "id": i + 1,
                    "external_id": f"S{i}",
                    "operator_id": config.local_operator_id,
                    "source": config.source,
                    "name": "合成场站",
                    "address": "模拟地址",
                    "district": "鼓楼区",
                    "source_sync_state": "active",
                }
                for i in batch
            ],
        )
    for batch in batched(range(counts.equipment), 1000):
        db.execute(
            insert(Equipment),
            [
                {
                    "id": i + 1,
                    "station_id": i % counts.stations + 1,
                    "external_id": f"E{i}",
                    "name": "合成设备",
                    "power_kw": 30,
                }
                for i in batch
            ],
        )
    for batch in batched(range(counts.connectors), 1000):
        db.execute(
            insert(Connector),
            [
                {"id": i + 1, "equipment_id": i % counts.equipment + 1, "external_id": f"C{i}"}
                for i in batch
            ],
        )


def run(db, counts):
    from app.config import ChargingIntegration
    from app.models import now
    from app.station_status_pull import _inventory, _parse_batch, import_customer_status
    from app.sync_schedule import quality

    config = ChargingIntegration(
        channel="benchmark",
        base_url="https://benchmark.invalid",
        client_operator_id="CLIENT001",
        upstream_operator_id="UPSTRM001",
        local_operator_id=1,
        area_codes={"350102": "鼓楼区"},
        operator_secret="synthetic",
        sig_secret="synthetic",
        data_secret="0123456789ABCDEF",
        data_iv="FEDCBA9876543210",
    )
    start = perf_counter()
    seed(db, config, counts)
    seeded = perf_counter()
    pulled = _inventory(db, config)
    loaded = perf_counter()
    timestamp = int(now().timestamp())
    rows = {f"S{i}": [] for i in range(counts.stations)}
    for i in range(counts.connectors):
        station = i % counts.equipment % counts.stations
        rows[f"S{station}"].append(
            {
                "ConnectorID": f"C{i}",
                "Status": (0, 1, 2, 3, 4, 255)[i % 6],
                "Time_stamp": timestamp,
            }
        )
    prepared = perf_counter()
    for batch in batched(pulled.stations, 50):
        payload = {
            "StationStatusInfos": [
                {"StationID": key, "ConnectorStatusInfos": rows[key]} for key in batch
            ]
        }
        _parse_batch(config, pulled, batch, payload)
    parsed = perf_counter()
    result = import_customer_status(db, config, pulled)
    db.flush()
    written = perf_counter()
    metrics = quality(db, config)
    queried = perf_counter()
    replay = import_customer_status(db, config, pulled)
    db.flush()
    replayed = perf_counter()
    if (
        result["changed"] != counts.connectors
        or result["excluded"]
        or result["missing"]
        or result["stale"]
        or metrics.stations != counts.stations
        or metrics.connectors != counts.connectors
        or metrics.missing
        or metrics.stale
        or replay["changed"]
        or replay["received"] != counts.connectors
    ):
        raise RuntimeError("Unexpected coverage, stale data or non-idempotent replay.")
    return {
        "synthetic": True,
        "equipment": counts.equipment,
        **result,
        "replay_changed": replay["changed"],
        "milliseconds": {
            "seed": round(1000 * (seeded - start), 2),
            "inventory": round(1000 * (loaded - seeded), 2),
            "parse": round(1000 * (parsed - prepared), 2),
            "write_and_flush": round(1000 * (written - parsed), 2),
            "quality": round(1000 * (queried - written), 2),
            "replay": round(1000 * (replayed - queried), 2),
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stations", type=int, default=500)
    parser.add_argument("--equipment", type=int, default=16000)
    parser.add_argument("--connectors", type=int, default=27000)
    counts = parser.parse_args()
    if not 1 <= counts.stations <= counts.equipment <= counts.connectors:
        parser.error("Expected 1 <= stations <= equipment <= connectors.")
    database = local_database()

    from app.db import SessionLocal
    from app.models import Operator

    with SessionLocal() as db:
        try:
            if (
                db.scalar(select(func.current_database())) != database
                or db.scalar(select(Operator.id).limit(1)) is not None
            ):
                raise SystemExit("Refusing to run outside the requested empty test database.")
            report = run(db, counts)
        finally:
            db.rollback()
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
