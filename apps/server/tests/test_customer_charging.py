import json
from base64 import b64decode, b64encode
from datetime import UTC, datetime
from hashlib import md5
from hmac import digest

import httpx
import pytest
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from pydantic import ValidationError

from app.config import ChargingIntegration, Settings
from app.customer_charging import ChargingClient, ChargingSyncError, pull_stations

KEY = b"0123456789ABCDEF"
IV = b"FEDCBA9876543210"


def configuration():
    return ChargingIntegration(
        channel="pilot",
        base_url="https://charging.example.test/api",
        client_operator_id="CLIENT001",
        upstream_operator_id="UPSTRM001",
        local_operator_id=1,
        area_codes={"350102": "鼓楼区"},
        operator_secret="registration-test",
        sig_secret="sign-test",
        data_secret=KEY.decode(),
        data_iv=IV.decode(),
        page_size=2,
    )


def test_customer_http_requires_explicit_opt_in():
    config = configuration().model_dump()
    config["base_url"] = "http://charging.example.test/api"
    with pytest.raises(ValidationError, match="requires an HTTPS base URL"):
        ChargingIntegration.model_validate(config)


def test_private_endpoint_http_option_cannot_authorize_a_legacy_pilot():
    config = configuration().model_dump()
    config.update(base_url="http://charging.example.test/api", allow_http=True)
    with pytest.raises(ValidationError, match="approved endpoint list"):
        Settings(
            _env_file=None,
            database_url="postgresql+psycopg://localhost/test",
            allowed_origins=["https://cloud.example.test"],
            charging_integration=config,
        )


@pytest.mark.parametrize(
    ("demo_mode", "allowed_origins", "allowed"),
    [
        (True, ["http://127.0.0.1:3080"], True),
        (False, ["http://127.0.0.1:3080"], False),
        (True, ["https://ronghub.example.test"], False),
    ],
)
def test_customer_http_opt_in_is_loopback_demo_only(demo_mode, allowed_origins, allowed):
    config = configuration().model_dump()
    config.update(base_url="http://charging.example.test/api", allow_http_for_local_demo=True)
    values = {
        "database_url": "postgresql+psycopg://localhost/test",
        "demo_mode": demo_mode,
        "sms_mode": "disabled",
        "allowed_origins": allowed_origins,
        "charging_integration": config,
    }
    if allowed:
        assert Settings(_env_file=None, **values).charging_integration.base_url == config["base_url"]
    else:
        with pytest.raises(ValidationError, match="requires a loopback-only demo"):
            Settings(_env_file=None, **values)


def signature(message):
    return digest(b"sign-test", message.encode(), md5).hex().upper()


def response(payload):
    data = json.dumps(payload, ensure_ascii=False).encode()
    padding_length = 16 - len(data) % 16
    encryptor = Cipher(algorithms.AES(KEY), modes.CBC(IV)).encryptor()
    data = b64encode(
        encryptor.update(data + bytes([padding_length]) * padding_length) + encryptor.finalize()
    ).decode()
    return httpx.Response(
        200, json={"Ret": 0, "Msg": "", "Data": data, "Sig": signature("0" + data)}
    )


def station(operator_id="UPSTRM001", area_code="350102"):
    return {
        "StationID": "S-1",
        "OperatorID": operator_id,
        "CountryCode": "CN",
        "AreaCode": area_code,
        "StationName": "联调充电站",
        "Address": "联调地址",
        "StationType": 1,
        "StationStatus": 50,
        "Construction": 203,
        "StationLng": 119.30,
        "StationLat": 26.05,
        "ParkNums": 0,
        "ServiceTel": "400-TEST",
        "EquipmentInfos": [
            {
                "EquipmentID": "P-1",
                "EquipmentName": "直流桩",
                "EquipmentType": 1,
                "Power": 120.5,
                "ConnectorInfos": [
                    {
                        "ConnectorID": "G-1",
                        "ConnectorName": "枪口 1",
                        "ConnectorType": 4,
                    }
                ],
            }
        ],
    }


def test_customer_signed_requests_refresh_token_and_filter_by_binding():
    config = configuration()
    calls = []
    signed_sequences = set()

    def upstream(request):
        assert request.url.host == "charging.example.test"
        envelope = json.loads(request.content)
        operator, data, stamp, seq = [
            envelope[key] for key in ("OperatorID", "Data", "TimeStamp", "Seq")
        ]
        assert operator == "CLIENT001"
        assert len(stamp) == 14 and stamp.isdecimal()
        assert len(seq) == 4 and seq.isdecimal()
        assert (stamp, seq) not in signed_sequences
        signed_sequences.add((stamp, seq))
        assert envelope["Sig"] == signature(operator + data + stamp + seq)
        decryptor = Cipher(algorithms.AES(KEY), modes.CBC(IV)).decryptor()
        plaintext = decryptor.update(b64decode(data)) + decryptor.finalize()
        payload = json.loads(plaintext[: -plaintext[-1]])
        method = request.url.path.split("/")[-1]
        calls.append(method)
        if method == "query_token":
            assert "authorization" not in request.headers
            assert payload == {"OperatorID": "CLIENT001", "OperatorSecret": "registration-test"}
            return response(
                {
                    "OperatorID": "CLIENT001",
                    "SuccStat": 0,
                    "TokenAvailableTime": 300,
                    "AccessToken": "expired" if len(calls) == 1 else "fresh",
                }
            )
        assert method == "query_stations_info"
        assert payload["LastQueryTime"] == "2026-12-08 08:00:00"
        assert payload["PageSize"] == 2
        if request.headers["Authorization"] == "Bearer expired":
            return httpx.Response(200, json={"Ret": 4002})
        assert request.headers["Authorization"] == "Bearer fresh"
        page = payload["PageNo"]
        rows = (
            [station(), station("OTHER0001")]
            if page == 1
            else [{**station(area_code="320102"), "StationID": "S-2"}, {}]
        )
        return response({"PageNo": page, "PageCount": 2, "ItemSize": 4, "StationInfos": rows})

    with httpx.Client(transport=httpx.MockTransport(upstream)) as http:
        result = pull_stations(
            config, ChargingClient(config, http), datetime(2026, 12, 8, tzinfo=UTC)
        )
    assert calls == [
        "query_token",
        "query_stations_info",
        "query_token",
        "query_stations_info",
        "query_stations_info",
    ]
    assert (len(result.records), result.excluded, result.invalid) == (1, 2, 1)
    normalized = result.records[0]
    assert normalized["coordinate_system"] == "gcj02"
    assert normalized["site_state"] == "normal"
    assert "parking_spaces" not in normalized
    assert normalized["equipment"][0]["connectors"][0]["status"] == "unknown"


def test_customer_station_query_reports_company_authorization_failure():
    class UnauthorizedStationQuery:
        def query(self, endpoint, payload):
            assert endpoint == "query_stations_info"
            return {
                "SuccStat": 1,
                "FailReason": 0,
                "FailReasonMsg": "企业未授权",
                "PageNo": 0,
                "PageCount": 0,
                "ItemSize": 0,
            }

    with pytest.raises(ChargingSyncError, match="企业未授权") as raised:
        pull_stations(configuration(), UnauthorizedStationQuery(), None)
    assert raised.value.code == "station_access"
    assert not raised.value.retryable


@pytest.mark.parametrize("duplicate", [True, False])
def test_customer_pagination_rejects_duplicate_or_truncated_inventory(duplicate):
    class InvalidPages:
        def query(self, endpoint, payload):
            assert "LastQueryTime" not in payload
            return {
                "PageNo": payload["PageNo"],
                "PageCount": 2,
                "ItemSize": 3,
                "StationInfos": [station()] if duplicate or payload["PageNo"] == 1 else [],
            }

    with pytest.raises(ChargingSyncError, match="分页结果"):
        pull_stations(configuration(), InvalidPages(), None)
