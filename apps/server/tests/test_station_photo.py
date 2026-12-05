"""Map cards show a submitted site photo from the station's filing (prototype hCt5mws3c)."""

import hashlib
import secrets
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.config import settings
from app.db import SessionLocal
from app.main import app
from app.models import Attachment, User
from app.workflows import act, create

PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00"
    b"\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc\xf8\x0f\x00\x00\x01\x01\x00\x05\x18\xd8N\x00"
    b"\x00\x00\x00IEND\xaeB`\x82"
)


def login(client, username, password):
    response = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert response.status_code == 200, response.text


def test_station_photo_requires_submitted_image_in_scope(accounts):
    names, password, stations = accounts
    storage = Path(settings.storage_path).resolve()
    storage.mkdir(parents=True, exist_ok=True)
    keys = []
    with SessionLocal.begin() as db:
        owner = db.scalar(select(User).where(User.username == names[0]))
        application = create(db, owner, stations[0], "access", {"proof": "演示材料"})
        aid = application.id
        for category, mime, body in [
            ("site_layout_photos", "image/png", PNG),
            ("project_filing", "image/png", PNG + b"filing"),
            ("site_photos", "application/pdf", b"%PDF-1.4"),
        ]:
            key = "photo-test-" + secrets.token_hex(12)
            (storage / key).write_bytes(body)
            keys.append(key)
            db.add(
                Attachment(
                    application_id=aid,
                    uploaded_by=owner.id,
                    storage_key=key,
                    filename=key + (".png" if mime.startswith("image") else ".pdf"),
                    content_type=mime,
                    size=len(body),
                    sha256=hashlib.sha256(body).hexdigest(),
                    category=category,
                )
            )
    url = f"/api/v1/map/stations/{stations[0]}/photo"
    try:
        with TestClient(app, client=("photo-owner-" + secrets.token_hex(5), 1)) as client:
            login(client, names[0], password)
            # Draft material is not shown on the map.
            assert client.get(url).status_code == 404
            with SessionLocal.begin() as db:
                owner = db.scalar(select(User).where(User.username == names[0]))
                act(db, owner, aid, "submit", 1, "")
            shown = client.get(url)
            assert shown.status_code == 200, shown.text
            assert shown.headers["content-type"] == "image/png"
            assert "no-store" in shown.headers["cache-control"]
            # Only the site photo categories count, not other filing images.
            assert shown.content == PNG
            assert client.get(f"/api/v1/map/stations/{stations[1]}/photo").status_code == 404
        with TestClient(app, client=("photo-other-" + secrets.token_hex(5), 1)) as client:
            login(client, names[1], password)
            assert client.get(url).status_code == 404
    finally:
        with SessionLocal.begin() as db:
            db.execute(delete(Attachment).where(Attachment.application_id == aid))
        for key in keys:
            (storage / key).unlink(missing_ok=True)
