import json
import secrets
from datetime import datetime, timedelta
from types import SimpleNamespace

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import delete, select
from test_customer_charging import configuration, response, station

from app.charging_pull_logs import purge_expired_pulls
from app.config import settings
from app.customer_charging import BEIJING
from app.db import SessionLocal
from app.main import app
from app.models import (
    ChargingPullLog,
    Connector,
    Equipment,
    RoleProfile,
    Station,
    SyncTask,
    User,
    now,
)
from app.sync import claim, execute

BASE = "/api/v1/charging-interfaces/me/records"


@pytest.fixture()
def connected(accounts, monkeypatch, business_login):
    names, password, station_ids = accounts
    with SessionLocal() as db:
        op = db.get(Station, station_ids[0]).operator_id
    config = configuration().model_copy(
        update={"local_operator_id": op, "channel": secrets.token_hex(5)}
    )
    monkeypatch.setattr(settings, "charging_integration", config)
    monkeypatch.setattr(
        settings, "charging_interface_key", SecretStr(Fernet.generate_key().decode())
    )
    with TestClient(app) as owner, TestClient(app) as other:
        login = business_login(owner, names[0], password)
        business_login(other, names[1], password)
        owner.headers["x-csrf-token"] = login.json()["csrf_token"]
        start = owner.post(
            "/api/v1/sync/tasks/me",
            json={"request_key": secrets.token_hex(10)},
        )
        assert start.status_code == 202, start.text
        task_id = start.json()["id"]
        try:
            yield owner, other, task_id, config
        finally:
            with SessionLocal.begin() as db:
                db.execute(delete(SyncTask).where(SyncTask.operator_id == op))
                stations = select(Station.id).where(Station.source == config.source)
                devices = select(Equipment.id).where(Equipment.station_id.in_(stations))
                db.execute(delete(Connector).where(Connector.equipment_id.in_(devices)))
                db.execute(delete(Equipment).where(Equipment.station_id.in_(stations)))
                db.execute(delete(Station).where(Station.source == config.source))


def install(monkeypatch, handler):
    def client(**kwargs):
        return httpx.Client(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr("app.sync.httpx", SimpleNamespace(Client=client))


def token():
    return response(
        {
            "OperatorID": "CLIENT001",
            "SuccStat": 0,
            "AccessToken": "test-only-bearer",
            "TokenAvailableTime": 3600,
        }
    )


def test_encrypted_pull_pages_refresh_scope_expiry_and_import(connected, monkeypatch):
    owner, other, task_id, config = connected
    calls = []

    def provider(req):
        calls.append(req)
        if req.url.path.endswith("query_token"):
            return token()
        if len(calls) == 2:
            return httpx.Response(401, json={"Ret": 4002, "Msg": "expired test-only-bearer"})
        if len(calls) == 4:
            return response(
                {
                    "PageNo": 1,
                    "PageCount": 2,
                    "ItemSize": 4,
                    "StationInfos": [
                        dict(
                            station(),
                            Extra={"AccessToken": "hidden-attribute", "Echo": "test-only-bearer"},
                        ),
                        dict(station("OTHER0001"), StationName="unrelated-station-name"),
                    ],
                }
            )
        return response(
            {
                "PageNo": 2,
                "PageCount": 2,
                "ItemSize": 4,
                "StationInfos": [
                    dict(station(), StationID="INVALID", StationName=""),
                    dict(
                        station(),
                        StationID="S-2",
                        EquipmentInfos=[],
                    ),
                ],
            }
        )

    install(monkeypatch, provider)
    assert execute(claim(task_id))
    task_url = f"{BASE}/{task_id}"
    page = owner.get(BASE, params={"method": "query_token", "status": "succeeded", "page_size": 1})
    assert page.status_code == 200, page.text
    item = page.json()["items"][0]
    assert (
        item["trigger"] == "operator"
        and item["methods"] == ["query_stations_info", "query_token"]
        and item["call_count"] == 5
        and item["result"]["stations_created"] == 2
    )
    assert item["result"]["excluded"] == item["result"]["invalid"] == 1
    assert "sealed_log" not in page.text and "charging.example" not in page.text
    assert owner.get(BASE, params={"status": "failed"}).json()["total"] == 0
    assert owner.get(BASE, params={"from_at": "2026-01-01"}).status_code == 422
    assert (
        owner.get(BASE, params={"from_at": (now() + timedelta(days=1)).isoformat()}).json()["total"]
        == 0
    )
    assert other.get(BASE).json()["total"] == 0
    assert other.get(task_url).status_code == 404
    detail = owner.get(task_url)
    assert detail.status_code == 200, detail.text
    rows = detail.json()["calls"]
    assert [r["http_status"] for r in rows] == [200, 401, 200, 200, 200]
    assert [r["page"] for r in rows] == [None, 1, None, 1, 2]
    assert rows[1]["error"] and all(r["available"] for r in rows)
    urls = [f"{task_url}/calls/{r['id']}" for r in rows]
    assert other.get(urls[0]).status_code == 404
    raw = owner.get(urls[0])
    assert raw.headers["cache-control"] == "no-store"
    assert "test-only-bearer" not in raw.text and "registration-test" not in raw.text
    assert json.loads(raw.json()["params_json"])["OperatorSecret"] == "****"
    assert json.loads(raw.json()["decoded_json"])["AccessToken"] == "****"
    assert "test-only-bearer" not in owner.get(urls[1]).text
    info = owner.get(urls[3])
    assert "unrelated-station-name" not in info.text
    assert "hidden-attribute" not in info.text and "test-only-bearer" not in info.text
    assert json.loads(info.json()["response_json"])["Data"] == "****"
    parsed = json.loads(info.json()["parsed_json"])
    assert parsed[0]["入库"] == "新增" and "超出" in parsed[1]["结果"]
    last = owner.get(urls[-1]).json()
    assert json.loads(last["params_json"])["PageNo"] == 2
    assert json.loads(last["request_json"]) == json.loads(calls[-1].content)
    assert json.loads(last["response_json"])["Data"] != "****"
    assert "StationName" in last["parsed_json"]
    assert config.base_url + "/query_stations_info" == last["url"]
    with SessionLocal.begin() as db:
        first, second = [db.get(ChargingPullLog, r["id"]) for r in rows[:2]]
        assert first.expires_at - first.requested_at == timedelta(days=7)
        assert second.expires_at - second.requested_at == timedelta(days=30)
        assert "CLIENT001" not in first.sealed_log
        first.sealed_log = second.sealed_log
        second.expires_at = now() - timedelta(seconds=1)
    assert owner.get(urls[0]).status_code == 503
    assert owner.get(urls[1]).status_code == 404
    purge_expired_pulls()
    detail = owner.get(task_url).json()
    assert len(detail["calls"]) == 5 and not detail["calls"][1]["available"]
    assert detail["duration_ms"] == item["duration_ms"]
    with SessionLocal.begin() as db:
        second = db.get(ChargingPullLog, rows[1]["id"])
        assert second.sealed_log is None
        second.requested_at = now() - timedelta(days=181)
    purge_expired_pulls()
    assert len(owner.get(task_url).json()["calls"]) == 4
    assert owner.get(task_url).json()["result"] == item["result"]


def test_retry_history_and_menu_permissions(connected, accounts, monkeypatch):
    owner, _, task_id, _config = connected

    def provider(req):
        if req.url.path.endswith("query_token"):
            return token()
        raise httpx.ConnectError("no-raw-error-or-headers")

    install(monkeypatch, provider)
    assert not execute(claim(task_id))
    path = f"{BASE}/{task_id}"
    assert owner.get(path).json()["status"] == "retry"
    with SessionLocal.begin() as db:
        db.get(SyncTask, task_id).available_at = now()
    install(monkeypatch, lambda req: httpx.Response(403, json={"Ret": 4001, "Data": "do-not-echo"}))
    assert not execute(claim(task_id))
    detail = owner.get(path)
    rows = detail.json()["calls"]
    assert detail.json()["status"] == "failed" and [r["attempt"] for r in rows] == [1, 1, 2]
    assert "no-raw-error" not in detail.text
    log = path + "/calls/" + str(rows[-1]["id"])
    assert "do-not-echo" not in owner.get(log).text
    assert "4001" in owner.get(log).json()["response_json"]
    with SessionLocal.begin() as db:
        profile = RoleProfile(
            name=secrets.token_hex(8),
            base_role="operator",
            permissions=["applications.read", "stations.read"],
        )
        db.add(profile)
        db.flush()
        user = db.scalar(select(User).where(User.username == accounts[0][0]))
        user.role_profile_id = profile.id
    try:
        assert owner.get(path).status_code == 200
        assert owner.get(log).status_code == 403
        with SessionLocal.begin() as db:
            db.get(User, user.id).allowed_districts = ["鼓楼区"]
        assert owner.get(BASE).status_code == 403
        denied = owner.post(
            "/api/v1/sync/tasks/me", json={"request_key": secrets.token_hex(8), "force_full": True}
        )
        assert denied.status_code == 403
    finally:
        with SessionLocal.begin() as db:
            db.get(User, user.id).role_profile_id = None
            db.flush()
            db.execute(delete(RoleProfile).where(RoleProfile.id == profile.id))


def test_pull_mode_empty_results_and_manual_full_refresh(connected, monkeypatch):
    owner, other, first_id, config = connected
    sync = "/api/v1/sync/tasks/me"
    rows = [station()]

    def provider(request):
        if request.url.path.endswith("query_token"):
            return token()
        return response(
            {
                "PageNo": 1,
                "PageCount": int(bool(rows)),
                "ItemSize": len(rows),
                "StationInfos": rows,
                "SuccStat": 0,
                "FailReason": 0,
                "FailReasonMsg": "",
            }
        )

    install(monkeypatch, provider)

    def run(task_id):
        assert execute(claim(task_id))
        path = f"{BASE}/{task_id}"
        task = owner.get(path).json()
        assert task["status"] == "succeeded"
        call = task["calls"][-1]
        params = owner.get(f"{path}/calls/{call['id']}").json()["params_json"]
        assert task["ledger_stations"] == 1
        assert other.get(path).status_code == 404
        for summary in (
            owner.get(sync).json()["task"],
            owner.get("/api/v1/charging-interfaces/me").json()["latest_pull"],
            owner.get(BASE).json()["items"][0],
        ):
            for field in ("pull_mode", "query_since", "ledger_stations", "result"):
                assert summary[field] == task[field]
        return task, json.loads(params)

    initial, params = run(first_id)
    assert initial["pull_mode"] == "full" and initial["query_since"] is None
    assert "LastQueryTime" not in params
    with SessionLocal() as db:
        cursor = db.get(SyncTask, first_id).source_cursor
        since = (cursor - timedelta(minutes=5)).replace(microsecond=0)

    rows.clear()
    automatic = {"request_key": secrets.token_hex(8)}
    scheduled = owner.post(sync, json=automatic).json()
    assert owner.post(sync, json={**automatic, "force_full": True}).status_code == 409
    delta, params = run(scheduled["id"])
    assert delta["pull_mode"] == "incremental" and delta["result"]["stations"] == 0
    assert datetime.fromisoformat(delta["query_since"]) == since
    assert params["LastQueryTime"] == since.astimezone(BEIJING).strftime("%Y-%m-%d %H:%M:%S")

    manual = {"request_key": secrets.token_hex(8), "force_full": True}
    assert owner.post(sync, json={**manual, "force_full": "false"}).status_code == 422
    scheduled = owner.post(sync, json=manual).json()
    assert owner.post(sync, json=manual).json()["id"] == scheduled["id"]
    assert owner.post(sync, json={"request_key": manual["request_key"]}).status_code == 409
    assert owner.post(sync, json={"request_key": secrets.token_hex(8)}).status_code == 409

    # A transport failure and a worker retry must not switch a forced pull back to incremental.
    def offline(request):
        if request.url.path.endswith("query_token"):
            return token()
        raise httpx.ConnectError("test offline")

    install(monkeypatch, offline)
    assert not execute(claim(scheduled["id"]))
    with SessionLocal.begin() as db:
        retry = db.get(SyncTask, scheduled["id"])
        assert retry.status == "retry" and retry.pull_mode == "full" and retry.query_since is None
        retry.available_at = now()
    install(monkeypatch, provider)
    full, params = run(scheduled["id"])
    assert full["attempts"] == 2
    assert full["pull_mode"] == "full" and full["result"]["stations"] == 0
    assert full["query_since"] is None and "LastQueryTime" not in params
    with SessionLocal() as db:
        assert db.get(SyncTask, full["id"]).source_cursor is None
        assert db.get(SyncTask, delta["id"]).source_cursor is None
        assert db.scalar(select(Station).where(Station.source == config.source)) is not None

    scheduled = owner.post(sync, json={"request_key": secrets.token_hex(8)}).json()
    following, _ = run(scheduled["id"])
    assert following["pull_mode"] == "incremental"
    assert following["query_since"] == delta["query_since"]

    rows.append(dict(station(), StationName="更新后的联调充电站"))
    manual["request_key"] = secrets.token_hex(8)
    refreshed, params = run(owner.post(sync, json=manual).json()["id"])
    assert "LastQueryTime" not in params and refreshed["result"]["stations_updated"] == 1
    with SessionLocal() as db:
        assert db.get(SyncTask, refreshed["id"]).source_cursor > cursor


def test_scheduled_incremental_and_status_reach_monitors(
    connected, monkeypatch, staff, business_login
):
    from test_customer_charging import IV, KEY

    from app import sync
    from app.charging_wire import ChargingWire
    from app.sync_schedule import enqueue_due

    owner, other, first, config = connected
    calls = []
    wire = ChargingWire(b"sign-test", KEY, IV)
    stamp = int(now().timestamp())

    def provider(request):
        method = request.url.path.split("/")[-1]
        envelope = json.loads(request.content)
        assert request.url.host == "charging.example.test"
        if method == "query_token":
            return token()
        assert request.headers["authorization"] == "Bearer test-only-bearer"
        params = wire.decrypt(envelope["Data"])
        calls.append((method, params))
        if method == "query_stations_info":
            rows = [] if "LastQueryTime" in params else [station()]
            return response(
                {"PageNo": 1, "PageCount": len(rows), "ItemSize": len(rows), "StationInfos": rows}
            )
        assert method == "query_station_status" and params == {"StationIDs": ["S-1"]}
        return response(
            {
                "StationStatusInfos": [
                    {
                        "StationID": "S-1",
                        "ConnectorStatusInfos": [
                            {"ConnectorID": "G-1", "Status": 3, "Time_stamp": stamp}
                        ],
                    }
                ]
            }
        )

    install(monkeypatch, provider)
    monkeypatch.setattr("app.station_status_pull.httpx", sync.httpx)
    assert execute(claim(first))
    with TestClient(app, client=("sync-" + secrets.token_hex(8), 1)) as admin:
        login = business_login(admin, staff[0][0], staff[1])
        source = {"source": config.source, "operator_id": config.local_operator_id}
        res = admin.put(
            "/api/v1/sync/schedule",
            headers={"x-csrf-token": login.json()["csrf_token"]},
            json={
                **source,
                "inventory_minutes": 1440,
                "status_minutes": 360,
                "orders_daily": False,
            },
        )
        assert res.status_code == 200 and res.json()["missing"] == 1
        for purpose in ("inventory", "status"):
            enqueue_due()
            with SessionLocal() as db:
                task = db.scalar(
                    select(SyncTask).where(
                        SyncTask.source == config.source, SyncTask.status == "pending"
                    )
                )
                assert task.purpose == purpose and task.pull_trigger == "scheduled"
            assert execute(claim(task.id))
        assert (
            len(calls) == 3
            and "LastQueryTime" not in calls[0][1]
            and "LastQueryTime" in calls[1][1]
        )
        quality = admin.get("/api/v1/sync/quality", params=source).json()
        assert quality["connectors"] == 1 and quality["missing"] == quality["stale"] == 0
        assert quality["last_inventory_at"] and quality["last_status_at"]
        rows = owner.get("/api/v1/page-views/monitoring").json()["items"]
        (row,) = [row for row in rows if row["source"] == config.source]
        assert (
            row["state"] == "charging"
            and datetime.fromisoformat(row["synced_at"]).timestamp() == stamp
        )
        assert not other.get("/api/v1/page-views/monitoring").json()["items"]
        record = owner.get(BASE).json()["items"][0]
        assert record["trigger"] == "scheduled" and record["pull_mode"] == "incremental"
