"""Check recovery-test cleanup with private files and simulated Compose commands."""

import tempfile
from contextlib import nullcontext
from pathlib import Path

import pytest


@pytest.fixture
def verification(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[3] / "scripts"))
    import verify_stack

    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    monkeypatch.setattr(verify_stack, "available_port", lambda: 3081)
    return verify_stack


@pytest.mark.parametrize("legacy", [False, True])
@pytest.mark.parametrize("failure", [None, KeyboardInterrupt, RuntimeError])
def test_verification_cleanup(verification, tmp_path, monkeypatch, legacy, failure):
    other = tmp_path / ".env.stack"
    other.write_text("unrelated")
    stopped = []

    def down(stack, *args):
        assert args == ("down", "--volumes", "--remove-orphans")
        assert stack.path.is_file()
        stopped.append(stack.path)
        if failure is RuntimeError and len(stopped) == 1:
            raise RuntimeError("Simulated teardown failure")

    monkeypatch.setattr(verification.Stack, "run", down)

    expected = pytest.raises(failure) if failure else nullcontext()
    with expected, verification.verification_stacks(legacy=legacy) as (key, source, target):
        roles = ("legacy-source", "legacy-target") if legacy else ("verify", "restore")
        for stack, role in zip((source, target), roles):
            assert stack.values["COMPOSE_PROJECT_NAME"] == f"ronghub-{role}-{key}"
            assert stack.path.parent.parent == tmp_path.resolve()
            assert stack.path.stat().st_mode & 0o777 == 0o600
        if failure is KeyboardInterrupt:
            raise KeyboardInterrupt

    assert len(set(stopped)) == 2
    assert list(tmp_path.iterdir()) == [other]
    assert other.read_text() == "unrelated"


def test_partial_initialization_removes_both_env_files(verification, tmp_path, monkeypatch):
    initialize = verification.initialize

    def fail_after_second_write(path, project, port):
        initialize(path, project, port)
        if project.startswith("ronghub-restore-"):
            raise OSError("setup failed")

    monkeypatch.setattr(verification, "initialize", fail_after_second_write)
    monkeypatch.setattr(verification.Stack, "run", lambda *args: pytest.fail("Unexpected Compose"))
    with pytest.raises(OSError, match="setup failed"), verification.verification_stacks():
        pytest.fail("Setup should have failed")
    assert not list(tmp_path.iterdir())
