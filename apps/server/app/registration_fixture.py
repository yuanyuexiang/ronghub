"""Local-only registration browser data with strict name and identity guards."""

import argparse
import json
import secrets
from pathlib import Path

from sqlalchemy import delete, select
from sqlalchemy.engine import make_url

from app.config import settings
from app.db import SessionLocal
from app.models import (
    Audit,
    LoginSession,
    Operator,
    Registration,
    RegistrationAction,
    RegistrationAttachment,
    User,
)

PREFIX = "浏览器注册-"


def main():
    if not settings.demo_mode or make_url(settings.database_url).host not in {
        "127.0.0.1",
        "localhost",
    }:
        raise SystemExit("Requires a local demo database")
    p = argparse.ArgumentParser()
    p.add_argument("action", choices=["prepare", "clean"])
    p.add_argument("--credit-code")
    args = p.parse_args()
    if args.action == "prepare":
        print(
            json.dumps(
                {
                    "company_name": PREFIX + secrets.token_hex(6),
                    "credit_code": "91" + secrets.token_hex(8).upper(),
                    "phone": "139" + str(secrets.randbelow(10**8)).zfill(8),
                },
                ensure_ascii=False,
            )
        )
        return
    with SessionLocal.begin() as db:
        r = db.scalar(select(Registration).where(Registration.credit_code == args.credit_code))
        if not r:
            return
        if not r.company_name.startswith(PREFIX):
            raise SystemExit("Refusing to remove a non-fixture registration")
        user = db.get(User, r.user_id) if r.user_id else None
        company = db.get(Operator, r.operator_id) if r.operator_id else None
        if user and user.username != r.username:
            raise SystemExit("Unexpected business account")
        if company and company.name != r.company_name:
            raise SystemExit("Unexpected business company")
        for a in db.scalars(
            select(RegistrationAttachment).where(RegistrationAttachment.registration_id == r.id)
        ):
            (Path(settings.storage_path).resolve() / a.storage_key).unlink(missing_ok=True)
            db.delete(a)
        db.flush()
        db.execute(delete(RegistrationAction).where(RegistrationAction.registration_id == r.id))
        db.execute(delete(Audit).where(Audit.object_id == r.id, Audit.action.like("registration.%")))
        db.delete(r)
        db.flush()
        if user:
            db.execute(delete(LoginSession).where(LoginSession.user_id == user.id))
            db.execute(delete(Audit).where(Audit.user_id == user.id))
            db.delete(user)
            db.flush()
        if company:
            db.execute(
                delete(Audit).where(Audit.object_id == company.id, Audit.action.like("company.%"))
            )
            db.delete(company)


if __name__ == "__main__":
    main()
