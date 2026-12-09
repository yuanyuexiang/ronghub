"""Seal provisioned callback credentials from standard input without echoing them."""

import argparse
import sys

from pydantic import ValidationError

from app.charging_interfaces import candidate, crypto_box, legacy_config
from app.charging_push import PushCredentials, unseal
from app.db import SessionLocal
from app.models import ChargingInterface, ChargingPushChannel, now


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operator_id", type=int)
    parser.add_argument("environment", choices=["test", "live"])
    args = parser.parse_args()
    box = crypto_box()
    if not box:
        raise SystemExit("Configure CHARGING_INTERFACE_KEY before provisioning credentials.")
    raw = sys.stdin.buffer.read(4097)
    try:
        credentials = PushCredentials.model_validate_json(raw) if len(raw) <= 4096 else None
    except ValidationError:
        credentials = None
    if not credentials:
        raise SystemExit("Invalid credential file. Check the four required fields and lengths.")
    with SessionLocal.begin() as db:
        channel = db.get(ChargingPushChannel, args.operator_id, with_for_update=True)
        if not channel or channel.status == "rejected":
            raise SystemExit("No eligible inbound application.")
        other_env = "live" if args.environment == "test" else "test"
        other = channel.active_credentials if other_env == "live" else channel.test_credentials
        other_key = unseal(box, other, channel.operator_id, other_env)
        outbound = db.get(ChargingInterface, channel.operator_id)
        pull = candidate(outbound) if outbound else legacy_config(channel.operator_id)
        for configured in (other_key, pull):
            if configured and any(
                getattr(configured, name) == getattr(credentials, name)
                for name in ("operator_secret", "sig_secret", "data_secret", "data_iv")
            ):
                raise SystemExit(
                    "Use distinct pull, inbound test and inbound production credentials."
                )
        sealed = credentials.seal(box, channel.operator_id, args.environment)
        if args.environment == "test":
            channel.test_credentials = sealed
            if channel.status == "testing":
                channel.version += 1
        else:
            channel.active_credentials = sealed
            if channel.status in {"active", "paused"}:
                channel.version += 1
        channel.credentials_changed_at = now()
    print("Inbound credentials configured.")


if __name__ == "__main__":
    main()
