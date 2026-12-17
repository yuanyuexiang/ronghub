"""Exercise backup rejection boundaries without Docker mutations."""

import importlib.util
import io
import json
import shutil
import subprocess
import tarfile
from pathlib import Path

import pytest
from cryptography.fernet import Fernet

spec = importlib.util.spec_from_file_location(
    "stack_ops", Path(__file__).resolve().parents[3] / "scripts/stack_ops.py"
)
ops = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ops)


def make_archive(path, name, kind=tarfile.REGTYPE):
    with tarfile.open(path, "w") as stream:
        entry = tarfile.TarInfo(name)
        entry.type = kind
        if kind == tarfile.REGTYPE:
            entry.size = 3
            stream.addfile(entry, io.BytesIO(b"pdf"))
        else:
            entry.linkname = "outside"
            stream.addfile(entry)


def test_configuration_is_private_and_excludes_dev_project(tmp_path):
    env = tmp_path / "stack.env"
    ops.initialize(env)
    assert env.stat().st_mode & 0o777 == 0o600
    original = env.read_bytes()
    with pytest.raises(ValueError):
        ops.initialize(env)
    assert env.read_bytes() == original
    with pytest.raises(ValueError):
        ops.initialize(tmp_path / "dev.env", project="ronghub")
    env.write_text(env.read_text().replace("ronghub-stack", "ronghub"))
    with pytest.raises(ValueError, match="namespace"):
        ops.Stack(env)


@pytest.mark.skipif(not shutil.which("docker"), reason="requires Docker Compose config")
@pytest.mark.parametrize("enabled", [False, True])
def test_cloud_pull_requires_private_opt_in_and_only_worker_gets_egress(
    tmp_path, monkeypatch, enabled
):
    env = tmp_path / "cloud.env"
    values = ops.initialize(env, project="ronghub-cloud-test")
    endpoints = json.dumps(
        {
            "sample": {
                "base_url": "https://provider.example.test/api/",
                "area_codes": {"350102": "鼓楼区"},
            }
        },
        ensure_ascii=False,
    )
    values.update(
        GHCR_OWNER="test",
        IMAGE_TAG="local",
        DOMAIN="cloud.example.test",
        PUBLIC_ORIGIN="https://cloud.example.test",
        CHARGING_INTERFACE_KEY=Fernet.generate_key().decode(),
    )
    # Neither an inherited local pilot nor a shell-only endpoint may activate cloud pulling.
    monkeypatch.setenv("CHARGING_INTEGRATION", '{"channel":"local"}')
    monkeypatch.setenv("CHARGING_INTERFACE_ENDPOINTS", endpoints)
    if enabled:
        values["CHARGING_INTERFACE_ENDPOINTS"] = endpoints
    env.write_text("".join(f"{k}={v}\n" for k, v in values.items()))
    stack = ops.Stack(env, ops.ROOT / "deploy/traefik.compose.yml")
    assert stack.cloud_pull_enabled is enabled
    config = json.loads(stack.run("config", "--format", "json", capture=True).stdout)
    assert config["networks"]["backend"]["internal"]
    for name, service in config["services"].items():
        environment = service.get("environment", {})
        assert ("charging_egress" in service["networks"]) == (enabled and name == "worker")
        assert ("proxy" in service["networks"]) == (name == "edge")
        if name in {"api", "worker"}:
            assert environment["CHARGING_INTERFACE_KEY"] == values["CHARGING_INTERFACE_KEY"]
            assert environment.get("CHARGING_INTEGRATION") in (None, "null")
            assert environment.get("CHARGING_INTERFACE_ENDPOINTS") == (
                endpoints if enabled else None
            )
        else:
            assert not any(key.startswith("CHARGING_") for key in environment)


@pytest.mark.parametrize(
    "name,kind",
    [
        ("../outside", tarfile.REGTYPE),
        ("/outside", tarfile.REGTYPE),
        ("nested/" + "a" * 48, tarfile.REGTYPE),
        ("a" * 48, tarfile.SYMTYPE),
        ("a" * 48, tarfile.LNKTYPE),
    ],
)
def test_unsafe_archive_rejected(tmp_path, name, kind):
    path = tmp_path / "attachments.tar"
    make_archive(path, name, kind)
    with pytest.raises(ValueError):
        ops.validate_archive(path)


def backup_files(path):
    (path / "database.dump").write_bytes(b"PGDMPfixture")
    make_archive(path / "attachments.tar", "a" * 48)
    files = {
        name: {"size": (path / name).stat().st_size, "sha256": ops.digest(path / name)}
        for name in ["database.dump", "attachments.tar"]
    }
    (path / "manifest.json").write_text(
        json.dumps(
            {
                "format": 1,
                "postgres_major": 17,
                "files": files,
            }
        )
    )


def test_corrupt_backup_does_not_stop_services(tmp_path, monkeypatch):
    backup_files(tmp_path)
    (tmp_path / "database.dump").write_bytes(b"PGDMPcorrupt")
    stack = object.__new__(ops.Stack)
    monkeypatch.setattr(stack, "stop_writers", lambda: pytest.fail("Must not stop services"))
    with pytest.raises(ValueError, match="checksum"):
        stack.restore(tmp_path)


def test_nonempty_restore_resumes_without_writing(tmp_path, monkeypatch):
    backup_files(tmp_path)
    stack = object.__new__(ops.Stack)
    resumed = []
    monkeypatch.setattr(stack, "stop_writers", lambda: ["api"])
    monkeypatch.setattr(stack, "resume", lambda previous: resumed.append(previous))

    def refuse(*args, **kwargs):
        assert args == ("python", "-m", "app.backup_integrity", "--require-empty")
        raise subprocess.CalledProcessError(1, "guard", stderr=b"Restore refused: populated")

    monkeypatch.setattr(stack, "tool", refuse)
    monkeypatch.setattr(stack, "run", lambda *a, **k: pytest.fail("Must not restore"))
    with pytest.raises(ValueError, match="Restore target not empty"):
        stack.restore(tmp_path)
    assert resumed == [["api"]]


@pytest.mark.parametrize("recover", [True, False])
def test_resume_handles_legacy_socket_timeout_and_keeps_readiness_deadline(monkeypatch, recover):
    from types import SimpleNamespace
    from unittest.mock import MagicMock

    class LegacySocketTimeout(OSError):
        pass

    stack = object.__new__(ops.Stack)
    stack.values = {"PUBLIC_ORIGIN": "http://127.0.0.1:12345"}
    commands = []
    monkeypatch.setattr(
        stack,
        "run",
        lambda *args, **kwargs: commands.append(args) or SimpleNamespace(stdout=b"api\nedge\n"),
    )
    monkeypatch.setattr(ops.socket, "timeout", LegacySocketTimeout)
    calls = []
    ready = MagicMock()
    ready.__enter__.return_value.status = 200

    def open_health(url, timeout):
        calls.append((url, timeout))
        if not recover or len(calls) == 1:
            raise LegacySocketTimeout("transient gateway read timeout")
        return ready

    monkeypatch.setattr(ops.urllib.request, "urlopen", open_health)
    clock = iter([0, 1] if recover else [0, 61])
    monkeypatch.setattr(ops.time, "monotonic", lambda: next(clock))
    sleeps = []
    monkeypatch.setattr(ops.time, "sleep", sleeps.append)
    if recover:
        stack.resume(["api", "worker"])
        assert len(calls) == 2 and sleeps == [0.5]
    else:
        with pytest.raises(RuntimeError, match="gateway origin is not ready"):
            stack.resume(["api", "worker"])
        assert len(calls) == 1 and sleeps == []
    assert all(path.endswith("/api/v1/health") and timeout == 3 for path, timeout in calls)
    assert commands[0] == ("start", "--wait", "--wait-timeout", "120", "api", "worker")
    assert all(command[0] in {"start", "ps"} for command in commands)
