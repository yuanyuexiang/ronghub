import secrets
from contextlib import ExitStack
from datetime import timedelta
from decimal import Decimal
from itertools import count

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import delete, select

from app.charging_interfaces import crypto_box
from app.charging_push import CALLBACK_PATH, PushCredentials, decode_notification, process_one
from app.charging_push_data import (
    METHODS,
    PushDataError,
    StationData,
    apply_message,
    connector_targets,
    order_energy_source,
)
from app.config import ChargingIntegration, settings
from app.customer_charging import BEIJING
from app.db import SessionLocal
from app.main import app
from app.models import (
    ChargingOrder,
    ChargingPushChannel,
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
            missing = {"StationInfo": [{"StationID": f"new-{tag}", "OperatorID": upstream}]}
            notification = "notification_stationInfo"
            assert post(provider, test_keys.wire(), notification, missing, token) == {"Status": 1}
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
            assert other.get(BASE + "/receipts").json()["total"] == 0
            assert operator.post(BASE + f"/receipts/{rows[0]['id']}/retry").status_code == 403
            assert (
                admin.get(BASE + "/receipts", params={"operator_id": other_id}).json()["total"] == 0
            )
            no_stamp = {
                "ConnectorStatusInfo": {
                    "ConnectorID": gun,
                    "Status": 3,
                    "UpdateTime": "private-value",
                }
            }
            assert post(provider, wire, method, no_stamp, live_token) == {"Status": 1}
            rejected = operator.get(BASE + "/receipts").json()["items"][0]
            assert rejected["error"] == "缺少必填字段 ConnectorStatusInfo.Time_stamp"
            assert not rejected["retryable"] and rejected["references"] == []
            assert "private-value" not in str(rejected)
            with SessionLocal() as db:
                assert db.get(ChargingPushReceipt, rejected["id"]).payload is None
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
            inventory = select(SyncTask).where(
                SyncTask.operator_id == operator_id, SyncTask.purpose == "inventory"
            )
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
