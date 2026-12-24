import hashlib
import json
import secrets
from contextlib import ExitStack
from datetime import timedelta
from decimal import Decimal
from itertools import count
from unittest.mock import Mock

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import delete, select, update

from app.charging_interfaces import crypto_box
from app.charging_push import (
    CALLBACK_PATH,
    Envelope,
    PushCredentials,
    decode_notification,
    process_one,
)
from app.charging_push_data import (
    METHODS,
    PushDataError,
    StationData,
    UnboundStation,
    apply_message,
    business_refs,
    check_targets,
    connector_targets,
    order_energy_source,
)
from app.charging_push_logs import purge_expired, read_log, save_log
from app.config import ChargingIntegration, settings
from app.customer_charging import BEIJING
from app.db import SessionLocal
from app.main import app
from app.models import (
    ChargingOrder,
    ChargingPushChannel,
    ChargingPushLog,
    ChargingPushReceipt,
    Connector,
    EnergyRecord,
    Equipment,
    FaultEvent,
    Station,
    SyncTask,
    now,
)
from app.sync import claim, execute

BASE = "/api/v1/charging-push"


def credentials():
    return PushCredentials(
        operator_secret=secrets.token_hex(16),
        sig_secret=secrets.token_hex(16),
        data_secret=secrets.token_hex(8),
        data_iv=secrets.token_hex(8),
    )


def login(stack, username, password):
    client = stack.enter_context(
        TestClient(app, base_url="https://testserver", client=(username, 1))
    )
    response = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert response.status_code == 200, response.text
    client.headers["x-csrf-token"] = response.json()["csrf_token"]
    return client


def test_station_status_mapping_and_stale_updates(accounts):
    with SessionLocal() as db:
        station = db.get(Station, accounts[2][0])
        channel = ChargingPushChannel(
            operator_id=station.operator_id, source=station.source, districts=[station.district]
        )
        submitted = now() - timedelta(minutes=1)
        for code, state in (
            (1, "constructing"),
            (0, "unknown"),
            (5, "offline"),
            (6, "maintenance"),
            (50, "normal"),
        ):
            submitted += timedelta(seconds=1)
            data = StationData.model_validate(
                {"StationInfo": [{"StationID": station.external_id, "StationStatus": code}]}
            )
            assert apply_message(db, channel, data, submitted) == 1
            db.flush()
            assert station.site_state == state
            assert apply_message(db, channel, data, submitted - timedelta(seconds=1)) == 0


def test_single_station_notification_uses_pull_id_and_checks_scope(accounts):
    wire = credentials().wire()
    method = "notification_stationInfo"
    body = {
        "StationID": "9000000000000000001",
        "ChannelID": "channel-a",
        "StationInfo": {
            "StationID": "3501000001",
            "channelId": "channel-a",
            "OperatorID": "UPSTRM001",
            "StationStatus": 6,
            "EquipmentInfos": [{"EquipmentID": "unverified-device"}],
        },
    }
    with SessionLocal() as db:
        station = db.get(Station, accounts[2][0])
        station.external_id = body["StationID"]
        channel = ChargingPushChannel(
            operator_id=station.operator_id,
            source=station.source,
            districts=[station.district],
            upstream_operator_id="UPSTRM001",
        )
        data = decode_notification(wire, method, wire.encrypt(body))
        assert business_refs(data) == [station.external_id]
        queued = data.model_dump(mode="json")
        assert "unverified-device" not in str(queued) and "channel-a" not in str(queued)
        check_targets(db, channel, data)
        assert apply_message(db, channel, StationData.model_validate(queued), now()) == 1
        assert station.site_state == "maintenance"

        channel.upstream_operator_id = "UPSTRM002"
        with pytest.raises(PushDataError, match="运营商编号"):
            check_targets(db, channel, data)
        channel.upstream_operator_id = "UPSTRM001"
        channel.districts = ["其他区"]
        with pytest.raises(UnboundStation):
            check_targets(db, channel, data)
        channel.districts = [station.district]
        station.external_id = body["StationInfo"]["StationID"]
        with pytest.raises(UnboundStation):
            check_targets(db, channel, data)


def test_single_station_notification_rejects_ambiguous_ids():
    wire = credentials().wire()
    method = "notification_stationInfo"
    item = {"StationID": "3501000001", "OperatorID": "UPSTRM001", "channelId": "channel-a"}
    body = {"ChannelID": "channel-a", "StationID": "9000000000000000001", "StationInfo": item}
    for invalid in (
        {**body, "ChannelID": "channel-b"},
        {**body, "StationID": "3501000002"},
        {**body, "StationInfo": {**item, "OperatorID": None}},
        {**body, "StationInfo": {**item, "StationID": None}},
    ):
        with pytest.raises(PushDataError, match="场站内外层编号不一致"):
            decode_notification(wire, method, wire.encrypt(invalid))
    expected = StationData.model_validate({"StationInfo": [item]})
    assert decode_notification(wire, method, wire.encrypt({"StationInfo": item})) == expected
    assert (
        decode_notification(
            wire, method, wire.encrypt({"StationInfo": item, "StationID": item["StationID"]})
        )
        == expected
    )


def test_connector_binding_distinguishes_missing_and_duplicate_within_scope(accounts):
    with SessionLocal() as db:
        station, other = [db.get(Station, sid) for sid in accounts[2]]
        channel = ChargingPushChannel(
            operator_id=station.operator_id, source=station.source, districts=[station.district]
        )

        def add_gun(owner, device):
            equipment = Equipment(station_id=owner.id, external_id=device, name=device, power_kw=60)
            db.add(equipment)
            db.flush()
            db.add(Connector(equipment_id=equipment.id, external_id="gun"))
            db.flush()

        add_gun(other, "outside")
        with pytest.raises(PushDataError, match="未找到枪口"):
            connector_targets(db, channel, ["gun"])
        add_gun(station, "first")
        assert connector_targets(db, channel, ["gun"])["gun"][0].id == station.id
        add_gun(station, "second")
        with pytest.raises(PushDataError, match="枪口编号重复"):
            connector_targets(db, channel, ["gun"])


@pytest.mark.parametrize("code", [True, False, 99, "private-value"])
def test_station_validation_identifies_field_without_disclosing_values(code):
    wire = credentials().wire()
    data = wire.encrypt({"StationInfo": [{"StationID": "private-id", "StationStatus": code}]})
    with pytest.raises(PushDataError) as error:
        decode_notification(wire, "notification_stationInfo", data)
    assert str(error.value) == "StationInfo[0].StationStatus 须为 0、1、5、6 或 50"


@pytest.mark.parametrize("soc", [-0.1, 100.1, 50.55])
def test_invalid_soc_is_rejected(soc):
    wire = credentials().wire()
    info = {"ConnectorID": "gun", "Status": 3, "Time_stamp": 1, "SOC": soc}
    with pytest.raises(PushDataError, match="ConnectorStatusInfo.SOC"):
        decode_notification(
            wire, "notification_stationStatus", wire.encrypt({"ConnectorStatusInfo": info})
        )


def test_notification_decryption_and_body_errors_are_distinct():
    wire = credentials().wire()
    with pytest.raises(PushDataError, match="报文解密失败"):
        decode_notification(wire, "notification_stationStatus", "invalid-base64")
    with pytest.raises(PushDataError, match="JSON 对象"):
        decode_notification(wire, "notification_stationStatus", wire.encrypt([]))


def test_push_log_keeps_exact_numbers_without_channel_keys(monkeypatch):
    box = Fernet(Fernet.generate_key())
    monkeypatch.setattr("app.charging_push_logs.crypto_box", lambda: box)
    body = {"OrderInfo": {"Elect": Decimal("123456789012.123456"), "Money": Decimal("12.50")}}
    receipt = ChargingPushReceipt(
        operator_id=1, id=42, method="notification_orderInfo", fingerprint="example",
        result={"accepted": True}, received_at=now(),
    )
    db, envelope = Mock(), Mock()
    envelope.model_dump.return_value = {"Data": "ciphertext"}
    save_log(db, box, receipt, envelope, body, {"Data": "reply"})
    log = db.add.call_args.args[0]
    view = read_log(db, receipt, log)
    db.get.assert_not_called()
    assert view.decoded_complete
    assert json.loads(view.decoded_json, parse_float=Decimal) == body
    assert '"Money": 12.50' in view.decoded_json


@pytest.mark.parametrize("is_test", [True, False])
def test_old_push_log_recovers_only_with_matching_channel_keys(monkeypatch, is_test):
    box = Fernet(Fernet.generate_key())
    monkeypatch.setattr("app.charging_push_logs.crypto_box", lambda: box)
    keys = credentials()
    wire = keys.wire()
    body = {"StationInfo": {"Address": "示例路", "EquipmentInfos": [{"Power": 35.5}]}}
    sender, stamp, seq = "TEST00001", "20261217123456", "0001"
    data = wire.encrypt(body)
    signed = sender + data + stamp + seq
    envelope = Envelope(
        OperatorID=sender, Data=data, TimeStamp=stamp, Seq=seq, Sig=wire.sign(signed)
    )
    receipt = ChargingPushReceipt(
        operator_id=1, id=42, method="notification_stationInfo", is_test=is_test,
        fingerprint=hashlib.sha256(signed.encode()).hexdigest(),
        result={"accepted": False}, received_at=now(),
    )
    db = Mock()
    channel = ChargingPushChannel(operator_id=1, sender_id=sender)
    db.get.return_value = channel
    save_log(db, box, receipt, envelope, body, wire.response({"Status": 1}))
    log = db.add.call_args.args[0]
    snapshot = json.loads(box.decrypt(log.sealed_log.encode()))
    snapshot.pop("version")
    snapshot["decoded"] = {"StationInfo": {"Address": "****"}}
    original = box.encrypt(json.dumps(snapshot).encode()).decode()
    log.sealed_log = original

    # The alternate environment must never be tried, even if its keys would decrypt.
    channel.test_credentials = keys.seal(box, 1, "test")
    channel.active_credentials = keys.seal(box, 1, "live")
    field, env = ("test_credentials", "test") if is_test else ("active_credentials", "live")
    full = read_log(db, receipt, log)
    assert full.decoded_complete and json.loads(full.decoded_json) == body
    assert log.sealed_log == original
    changed_iv = keys.model_copy(update={"data_iv": credentials().data_iv})
    for invalid in (None, keys.seal(box, 2, env), credentials().seal(box, 1, env),
                    changed_iv.seal(box, 1, env)):
        setattr(channel, field, invalid)
        fallback = read_log(db, receipt, log)
        assert not fallback.decoded_complete
        assert json.loads(fallback.decoded_json) == snapshot["decoded"]


def check_log_access(operator, other, admin, association, rows, monkeypatch):
    order = next(row for row in rows if row["method"] == "notification_orderInfo")
    log_url = BASE + f"/receipts/{order['id']}/log"
    own = operator.get(log_url)
    assert own.status_code == 200 and own.headers["cache-control"] == "no-store"
    assert admin.get(log_url).json() == own.json()
    assert other.get(log_url).status_code == 404
    assert association.get(log_url).status_code == 403
    with monkeypatch.context() as patch:
        patch.setattr(
            "app.authorization.permissions", lambda db, user: {"applications.read", "sync.read"}
        )
        for actor in (operator, admin):
            assert actor.get(BASE + "/receipts").status_code == 200
            assert actor.get(log_url).status_code == 403
    assert own.json()["decoded_complete"] is True
    data = json.loads(own.json()["decoded_json"])["OrderInfo"]
    assert data["StartChargeSeq"] == "OID-1" and data["MobileNumber"] == "not-in-the-ledger"
    assert data["Money"] == "12.50"
    assert own.json()["response_status"] == 0
    with SessionLocal() as db:
        for item in rows:
            record = db.get(ChargingPushReceipt, item["id"])
            log = db.get(ChargingPushLog, record.id)
            days = 7 if record.status == "applied" else 30
            assert log.expires_at == record.received_at + timedelta(days=days)
            assert "Data" not in item and "decoded_json" not in item
    with monkeypatch.context() as patch:
        patch.setattr(settings, "charging_interface_key", SecretStr(Fernet.generate_key().decode()))
        assert operator.get(log_url).status_code == 503


def check_reconciliation_access(task_id, admin, others, monkeypatch):
    url = f"/api/v1/sync/tasks/{task_id}/reconciliation"
    response = admin.get(url)
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert response.json()["difference_count"] == 0
    assert response.json()["matched_orders"] == 1
    assert response.json()["upstream_kwh"] == response.json()["local_kwh"] == "42.005000"
    for actor in others:
        assert actor.get(url).status_code == 403
    for grant in ("orders.read", "sync.read"):
        with monkeypatch.context() as patch:
            patch.setattr("app.authorization.permissions", lambda db, user, grant=grant: {grant})
            assert admin.get(url).status_code == 403
    with monkeypatch.context() as patch:
        patch.setattr("app.scopes.districts", lambda user: ["测试"])
        assert admin.get(url).status_code == 403


def test_push_registration_wire_receipts_tenant_isolation_and_backfill(
    accounts, staff, monkeypatch
):
    names, password, station_ids = accounts
    regulator_name, association_name = staff[0]
    tag = secrets.token_hex(4)
    sender = "T" + tag.upper()
    site = f"site-{tag}"
    gun, other_gun = f"gun-{tag}", f"outside-{tag}"
    upstream = "UPSTRM001"
    test_keys, live_keys = credentials(), credentials()
    key = SecretStr(Fernet.generate_key().decode())
    seq = count(1)
    monkeypatch.setattr(settings, "charging_interface_key", key)
    business_day = now().astimezone(BEIJING).date() - timedelta(days=1)
    source = f"customer-{tag}-{upstream}"
    with SessionLocal.begin() as db:
        station, outside = [db.get(Station, sid) for sid in station_ids]
        operator_id, other_id = station.operator_id, outside.operator_id
        station.source, station.external_id, station.site_state = source, site, "normal"
        for record, ref in [(station, gun), (outside, other_gun)]:
            equipment = Equipment(
                station_id=record.id, external_id=ref, name="联调设备", power_kw=60
            )
            db.add(equipment)
            db.flush()
            db.add(Connector(equipment_id=equipment.id, external_id=ref, status="unknown"))
    monkeypatch.setattr(
        settings,
        "charging_integration",
        ChargingIntegration(
            base_url="https://charging.example.test",
            channel=tag,
            local_operator_id=operator_id,
            client_operator_id="CLIENT001",
            upstream_operator_id=upstream,
            area_codes={"350102": "测试"},
            operator_secret=live_keys.operator_secret,
            sig_secret=live_keys.sig_secret,
            data_secret=live_keys.data_secret,
            data_iv=live_keys.data_iv,
        ),
    )
    current = now() - timedelta(seconds=1)
    order = {
        "OperatorID": upstream,
        "ConnectorID": gun,
        "StartChargeSeq": "OID-1",
        "StartTime": f"{business_day} 08:00:00",
        "EndTime": f"{business_day} 09:00:00",
        "Elect": "42.005",
        "Money": "12.50",
        "MobileNumber": "not-in-the-ledger",
    }
    examples = {
        "notification_stationStatus": {
            "ConnectorStatusInfo": {
                "ConnectorID": gun,
                "Status": 3,
                "Time_stamp": int(current.timestamp()),
                "VoltageA": "220.5",
                "SOC": 65.5,
            }
        },
        "notification_alarmInfo": {
            "AlarmInfos": [
                {
                    "ConnectorID": gun,
                    "Alert_time": (current - timedelta(minutes=1))
                    .astimezone(BEIJING)
                    .strftime("%Y-%m-%d %H:%M:%S"),
                    "Alert_code": 104,
                    "Status": 0,
                }
            ]
        },
        "notification_orderInfo": {"OrderInfo": order},
        "notification_stationInfo": {
            "StationInfo": [
                {
                    "StationID": site,
                    "OperatorID": upstream,
                    "StationStatus": 6,
                    "BusineHours": "08:00-21:00",
                    "StationName": "ignored",
                    "StationTel": "0591-00000000",
                }
            ]
        },
    }

    def envelope(wire, payload, stamp=None):
        timestamp = (stamp or now()).astimezone(BEIJING).strftime("%Y%m%d%H%M%S")
        data = wire.encrypt(payload)
        sequence = f"{next(seq):04d}"
        return {
            "OperatorID": sender,
            "TimeStamp": timestamp,
            "Seq": sequence,
            "Data": data,
            "Sig": wire.sign(sender + data + timestamp + sequence),
        }

    def post(client, wire, method, payload, token=None, existing=None):
        response = client.post(
            CALLBACK_PATH + "/" + method,
            json=existing or envelope(wire, payload),
            headers={"Authorization": f"Bearer {token}"} if token else {},
        )
        assert response.status_code == 200, response.text
        reply = response.json()
        assert wire.matches(f"{reply['Ret']}{reply['Msg']}{reply['Data']}", reply["Sig"])
        return wire.decrypt(reply["Data"])

    def request_token(client, keys):
        return post(
            client,
            keys.wire(),
            "query_token",
            {
                "OperatorID": sender,
                "OperatorSecret": keys.operator_secret.get_secret_value(),
            },
        )["AccessToken"]

    try:
        with ExitStack() as stack:
            operator, other, admin, association = [
                login(stack, name, password)
                for name in (
                    names[0],
                    names[1],
                    regulator_name,
                    association_name,
                )
            ]
            provider = stack.enter_context(TestClient(app, base_url="https://testserver"))
            assert operator.get(BASE + "/me").json()["submission_enabled"]
            response = operator.post(
                BASE + "/me",
                json={
                    "version": 0,
                    "sender_id": sender,
                    "upstream_operator_id": upstream,
                    "methods": list(METHODS),
                    "contact_name": "演示联调",
                    "contact_phone": "0591-00000000",
                },
            )
            assert response.status_code == 200, response.text
            assert response.json()["status"] == "pending"
            assert other.get(BASE + "/me").json()["channel"] is None
            assert association.get(BASE + "/channels").status_code == 403
            route = f"{BASE}/channels/{operator_id}"
            assert other.get(route).status_code == 403
            assert any(
                item["target"] == "charging_push"
                for item in admin.get("/api/v1/inbox").json()["items"]
            )
            with SessionLocal.begin() as db:
                channel = db.get(ChargingPushChannel, operator_id)
                box = crypto_box()
                channel.test_credentials = test_keys.seal(box, operator_id, "test")
                channel.active_credentials = live_keys.seal(box, operator_id, "live")
            opening = {"action": "open_test", "version": 1, "source": source, "districts": ["测试"]}
            assert (
                admin.post(route + "/actions", json={**opening, "districts": ["越权"]}).status_code
                == 422
            )
            response = admin.post(route + "/actions", json=opening)
            assert response.status_code == 200, response.text
            assert response.json()["status"] == "testing"
            assert test_keys.data_secret.get_secret_value() not in response.text
            activate = {"action": "activate", "version": response.json()["version"]}
            assert admin.post(route + "/actions", json=activate).status_code == 409
            token = request_token(provider, test_keys)
            missing = {
                "StationID": "9000000000000000001",
                "ChannelID": "sample-channel",
                "StationInfo": {
                    "channelId": "sample-channel",
                    "StationID": "0000000001",
                    "OperatorID": upstream,
                    "Address": "示例路 1 号",
                    "AreaCode": "350102",
                    "BarrierFlag": 0,
                    "BusineHours": "08:00-21:00",
                    "CanopyFlag": False,
                    "Construction": None,
                    "CountryCode": "CN",
                    "ElectricityFee": "0.8000",
                    "EquipmentInfos": [{
                        "ConnectorInfos": [{"ConnectorID": str(i)} for i in range(105)],
                    }],
                    "扩展字段": [{"a-b": {"厂家字段": [1, "", True, 9999999999999999999]}}],
                },
            }
            notification = "notification_stationInfo"
            assert post(provider, test_keys.wire(), notification, missing, token) == {"Status": 1}
            rejected = operator.get(BASE + "/receipts").json()["items"][0]
            assert rejected["error"] == "场站未获授权或未完成台账绑定"
            site_log = operator.get(BASE + f"/receipts/{rejected['id']}/log").json()
            assert site_log["decoded_complete"] is True
            assert json.loads(site_log["decoded_json"]) == missing
            with SessionLocal() as db:
                assert not db.scalar(select(SyncTask.id).where(SyncTask.operator_id == operator_id))
            for method, payload in examples.items():
                assert post(provider, test_keys.wire(), method, payload, token) == {"Status": 0}
                assert process_one()
            with SessionLocal() as db:
                assert (
                    db.scalar(
                        select(ChargingOrder.id).where(ChargingOrder.operator_id == operator_id)
                    )
                    is None
                )
                assert db.get(Station, station_ids[0]).site_state == "normal"
            response = admin.post(route + "/actions", json=activate)
            assert response.status_code == 200, response.text
            assert response.json()["status"] == "active"
            assert set(response.json()["verified_methods"]) == set(METHODS)
            assert admin.get(route).json()["can_backfill"]
            wire = live_keys.wire()
            live_token = request_token(provider, live_keys)
            headers = {"Authorization": f"Bearer {live_token}"}
            method = "notification_stationStatus"
            wrong = envelope(wire, examples[method])
            assert (
                provider.post(
                    CALLBACK_PATH + "/" + method,
                    json=wrong,
                    headers={"Authorization": f"Bearer {token}"},
                ).status_code
                == 401
            )
            assert (
                provider.post(
                    CALLBACK_PATH + "/" + method, json={**wrong, "Sig": "0" * 32}, headers=headers
                ).status_code
                == 401
            )
            expired = envelope(wire, examples[method], now() - timedelta(minutes=6))
            assert (
                provider.post(
                    CALLBACK_PATH + "/" + method, json=expired, headers=headers
                ).status_code
                == 401
            )
            wrong_owner = {
                "ConnectorStatusInfo": {
                    "ConnectorID": other_gun,
                    "Status": 3,
                    "Time_stamp": int(current.timestamp()),
                }
            }
            assert post(provider, wire, method, wrong_owner, live_token) == {"Status": 1}
            rejected = operator.get(BASE + "/receipts").json()["items"][0]
            assert "未找到枪口" in rejected["error"] and rejected["references"] == [other_gun]
            for name, payload in examples.items():
                incoming = envelope(wire, payload)
                assert post(provider, wire, name, payload, live_token, incoming) == {"Status": 0}
                assert post(provider, wire, name, payload, live_token, incoming) == {"Status": 0}
                assert process_one()
            late = {
                "ConnectorStatusInfo": {
                    "ConnectorID": gun,
                    "Status": 0,
                    "Time_stamp": int(current.timestamp()) - 60,
                }
            }
            assert post(provider, wire, method, late, live_token) == {"Status": 0}
            assert process_one()
            recovery = {
                "AlarmInfos": [{**examples["notification_alarmInfo"]["AlarmInfos"][0], "Status": 1}]
            }
            assert post(provider, wire, "notification_alarmInfo", recovery, live_token) == {
                "Status": 0
            }
            assert process_one()
            rows = operator.get(BASE + "/receipts").json()["items"]
            assert len(rows) == 12 and all(row["operator_id"] == operator_id for row in rows)
            assert "not-in-the-ledger" not in str(rows)
            order_receipt = next(row for row in rows if row["method"] == "notification_orderInfo")
            assert order_receipt["references"] == [gun, "**ID-1"]
            check_log_access(operator, other, admin, association, rows, monkeypatch)
            assert other.get(BASE + "/receipts").json()["total"] == 0
            assert operator.post(BASE + f"/receipts/{rows[0]['id']}/retry").status_code == 403
            assert (
                admin.get(BASE + "/receipts", params={"operator_id": other_id}).json()["total"] == 0
            )
            # An accepted callback can fail asynchronously. Retrying must keep the same reply.
            def fail_apply(*_args):
                raise PushDataError("模拟写入失败")

            assert post(provider, wire, method, examples[method], live_token) == {"Status": 0}
            with monkeypatch.context() as patch:
                patch.setattr("app.charging_push.apply_message", fail_apply)
                assert process_one()
            failed = operator.get(BASE + "/receipts").json()["items"][0]
            assert failed["retryable"] and failed["status"] == "failed"
            failed_url = BASE + f"/receipts/{failed['id']}"
            failed_log = admin.get(failed_url + "/log").json()
            assert failed_log["response_status"] == 0
            assert json.loads(failed_log["decoded_json"])["ConnectorStatusInfo"]["SOC"] == 65.5
            with SessionLocal() as db:
                log = db.get(ChargingPushLog, failed["id"])
                record = db.get(ChargingPushReceipt, failed["id"])
                assert log.expires_at == record.received_at + timedelta(days=30)
            assert admin.post(failed_url + "/retry").status_code == 200
            assert process_one()
            assert admin.get(failed_url + "/log").json()["response_json"] == failed_log["response_json"]

            no_stamp = {
                "ConnectorStatusInfo": {
                    "ConnectorID": gun,
                    "Status": 3,
                    "UpdateTime": "private-value",
                }
            }
            malformed = envelope(wire, no_stamp)
            reply = provider.post(CALLBACK_PATH + "/" + method, json=malformed, headers=headers)
            assert wire.decrypt(reply.json()["Data"]) == {"Status": 1}
            rejected = operator.get(BASE + "/receipts").json()["items"][0]
            assert rejected["error"] == "缺少必填字段 ConnectorStatusInfo.Time_stamp"
            assert not rejected["retryable"] and rejected["references"] == []
            assert "private-value" not in str(rejected)
            log_url = BASE + f"/receipts/{rejected['id']}/log"
            log = operator.get(log_url).json()
            assert json.loads(log["request_json"]) == malformed
            assert json.loads(log["response_json"]) == reply.json() and log["response_status"] == 1
            assert json.loads(log["decoded_json"]) == no_stamp
            assert log["decoded_complete"] and live_token not in str(log)
            with SessionLocal.begin() as db:
                assert db.get(ChargingPushReceipt, rejected["id"]).payload is None
                saved = db.get(ChargingPushLog, rejected["id"])
                assert gun not in saved.sealed_log and malformed["Data"] not in saved.sealed_log
                opened = box.decrypt(saved.sealed_log.encode())
                assert b"private-value" in opened and live_token.encode() not in opened
                saved.sealed_log = db.get(ChargingPushLog, rows[0]["id"]).sealed_log
            assert operator.get(log_url).status_code == 503
            with SessionLocal.begin() as db:
                db.get(ChargingPushLog, rejected["id"]).expires_at = now()
            assert operator.get(log_url).status_code == 404
            purge_expired()
            with SessionLocal() as db:
                assert db.get(ChargingPushLog, rejected["id"]) is None
                assert db.get(ChargingPushReceipt, rejected["id"]).status == "rejected"
            bad_cipher = envelope(wire, {})
            bad_cipher["Data"] = "private-plaintext"
            bad_cipher["Sig"] = wire.sign(
                sender + bad_cipher["Data"] + bad_cipher["TimeStamp"] + bad_cipher["Seq"]
            )
            assert post(provider, wire, method, {}, live_token, bad_cipher) == {"Status": 1}
            rejected = operator.get(BASE + "/receipts").json()["items"][0]
            log = operator.get(BASE + f"/receipts/{rejected['id']}/log").json()
            assert log["decoded_json"] is None and "private-plaintext" not in str(log)
            assert not log["decoded_complete"]
            assert log["response_status"] == 1
            monkeypatch.setattr(
                "app.sync.ChargingClient.query",
                lambda _client, _endpoint, query: {
                    "OrderInfos": [order] if query["QueryStartTime"].endswith("06:00:00") else [],
                },
            )
            pull = admin.post(
                route + "/order-backfill",
                json={"day": str(business_day), "request_key": tag + "-orders"},
            )
            assert pull.status_code == 202, pull.text
            task_id = pull.json()["id"]
            assert execute(claim(task_id))
            with SessionLocal() as db:
                station = db.get(Station, station_ids[0])
                assert station.site_state == "maintenance" and station.name == "隔离测试"
                assert (
                    db.scalar(select(Connector.status).where(Connector.external_id == gun))
                    == "charging"
                )
                assert (
                    db.scalar(
                        select(FaultEvent.status).where(FaultEvent.operator_id == operator_id)
                    )
                    == "recovered"
                )
                assert (
                    len(
                        db.scalars(
                            select(ChargingOrder).where(ChargingOrder.operator_id == operator_id)
                        ).all()
                    )
                    == 1
                )
                energy = db.scalars(
                    select(EnergyRecord).where(EnergyRecord.station_id == station.id)
                ).all()
                assert len(energy) == 1 and energy[0].kwh == Decimal("42.005")
                assert energy[0].source == order_energy_source(source)
                assert db.get(SyncTask, task_id).result == {"orders": 1, "changed": 0}
            check_reconciliation_access(task_id, admin, (operator, other, association), monkeypatch)
            # An empty upstream day must surface the unmatched local order without deleting it.
            with monkeypatch.context() as patch:
                patch.setattr("app.sync.ChargingClient.query", lambda *_: {"OrderInfos": []})
                key = tag + "-recheck"
                again = admin.post(
                    route + "/order-backfill",
                    json={"day": str(business_day), "request_key": key},
                )
                assert again.status_code == 202, again.text
                second = again.json()["id"]
                assert execute(claim(second))
            tasks = admin.get("/api/v1/sync/tasks", params={"request_key": key})
            assert tasks.json()["items"][0]["difference_count"] == 1
            assert "differences" not in tasks.text
            detail = admin.get(f"/api/v1/sync/tasks/{second}/reconciliation")
            assert detail.json()["difference_count"] == 1
            assert detail.json()["differences"][0]["order_hint"] == "**ID-1"
            assert detail.json()["local_kwh"] == "42.005000"
            assert "not-in-the-ledger" not in detail.text and "OID-1" not in detail.text
            inventory = select(SyncTask).where(
                SyncTask.operator_id == operator_id, SyncTask.purpose == "inventory"
            )
            missing = {"StationInfo": [{"StationID": f"new-{tag}", "OperatorID": upstream}]}
            for bad in (
                {"StationInfo": [{"StationID": "unattributed"}]},
                {"StationInfo": [{"StationID": "foreign", "OperatorID": "NOTOURS01"}]},
                {"StationInfo": missing["StationInfo"] * 2},
            ):
                assert post(provider, wire, notification, bad, live_token) == {"Status": 1}
            with SessionLocal() as db:
                assert db.scalar(inventory) is None
            for _ in range(2):
                assert post(provider, wire, notification, missing, live_token) == {"Status": 1}
            with SessionLocal() as db:
                refresh = db.scalars(inventory).one()
                assert refresh.source == source and refresh.status == "pending"
                assert (
                    db.scalar(select(Station.id).where(Station.external_id == f"new-{tag}")) is None
                )
            version = response.json()["version"]
            edit = {
                "sender_id": sender,
                "upstream_operator_id": upstream,
                "contact_name": "变更测试",
                "contact_phone": "0591-00000000",
                "methods": [method],
                "version": version,
            }

            def change_action(name, version, note=""):
                return admin.post(
                    route + "/actions",
                    json={
                        "action": name,
                        "version": version,
                        "note": note,
                    },
                )

            assert other.post(BASE + "/me", json=edit).status_code == 409
            result = operator.post(BASE + "/me", json=edit)
            assert result.status_code == 200, result.text
            assert (
                result.json()["status"] == "active"
                and result.json()["change"]["status"] == "pending"
            )
            assert operator.post(BASE + "/me", json=edit).status_code == 409
            assert change_action("reject_change", version + 1, "退回修改").status_code == 200
            assert operator.get(BASE + "/me").json()["channel"]["contact_name"] == "演示联调"
            assert (
                operator.post(BASE + "/me", json={**edit, "version": version + 2}).status_code
                == 200
            )
            result = change_action("approve_change", version + 3)
            assert result.status_code == 200, result.text
            assert result.json()["contact_name"] == "变更测试" and result.json()["methods"] == [
                method
            ]
            version = result.json()["version"]
            assert (
                operator.post(
                    BASE + "/me", json={**edit, "methods": list(METHODS), "version": version}
                ).status_code
                == 200
            )
            assert change_action("approve_change", version + 1).status_code == 409
            assert change_action("test_change", version + 1).status_code == 200
            trial_token = request_token(provider, test_keys)
            still_live = request_token(provider, live_keys)
            assert post(provider, wire, method, late, still_live) == {"Status": 0}
            assert process_one()
            assert change_action("approve_change", version + 2).status_code == 409
            for test_method, payload in examples.items():
                assert post(provider, test_keys.wire(), test_method, payload, trial_token) == {
                    "Status": 0
                }
                assert process_one()
            assert set(admin.get(route).json()["channel"]["change"]["verified_methods"]) == set(
                METHODS
            )
            # Aging off diagnostics and summaries must not invalidate an ongoing trial.
            with SessionLocal.begin() as db:
                db.execute(
                    update(ChargingPushReceipt)
                    .where(ChargingPushReceipt.operator_id == operator_id)
                    .values(received_at=now() - timedelta(days=181))
                )
            while purge_expired(batch_size=5):
                pass
            assert operator.get(BASE + "/receipts").json()["total"] == 0
            with SessionLocal() as db:
                assert db.get(ChargingPushLog, rows[0]["id"]) is None
            result = change_action("approve_change", version + 2)
            assert result.status_code == 200, result.text
            assert result.json()["change"] is None and result.json()["status"] == "active"
            version = result.json()["version"]
            assert (
                admin.post(
                    route + "/actions",
                    json={"version": version, "action": "pause", "note": "联调暂停"},
                ).status_code
                == 200
            )
            assert (
                provider.post(
                    CALLBACK_PATH + "/" + method, json=envelope(wire, late), headers=headers
                ).status_code
                == 401
            )
    finally:
        with SessionLocal.begin() as db:
            for model in (ChargingPushReceipt, ChargingPushChannel, SyncTask):
                db.execute(delete(model).where(model.operator_id == operator_id))
            db.execute(delete(EnergyRecord).where(EnergyRecord.station_id == station_ids[0]))
            equipment = select(Equipment.id).where(Equipment.station_id.in_(station_ids))
            db.execute(delete(Connector).where(Connector.equipment_id.in_(equipment)))
            db.execute(delete(Equipment).where(Equipment.station_id.in_(station_ids)))
