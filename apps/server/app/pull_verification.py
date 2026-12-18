"""Automatic verification of saved pull settings. All transitions lock the operator first."""

import secrets

from sqlalchemy import select

from app.charging_interfaces import (
    candidate,
    configured_source,
    pending_verification,
    policy_hash,
    source_conflicts,
)
from app.customer_charging import ChargingSyncError
from app.db import SessionLocal
from app.models import (
    Audit,
    ChargingInterface,
    ChargingInterfaceChange,
    ChargingPullHistory,
    Operator,
    now,
)


def check_binding(db, config):
    from app.sync import lock_sync_source

    operator_id = config.local_operator_id
    lock_sync_source(db, config.source)
    source = configured_source(db, operator_id)
    history = db.get(ChargingPullHistory, operator_id)
    if not source and history:
        source = history.source
    if (source and config.source != source) or source_conflicts(db, config):
        raise ChargingSyncError("source_conflict")


def finish(db, row, config=None, error=None):
    """Activate exactly this version, or retain the previous working connection on failure."""
    from app.sync import enqueue_once

    operator_id = row.operator_id
    version = row.version
    if config:
        check_binding(db, config)
        if isinstance(row, ChargingInterfaceChange):
            live = db.get(ChargingInterface, operator_id)
            for field in (
                "sealed_config",
                "service_origin",
                "client_operator_id",
                "upstream_operator_id",
                "contact_name",
                "contact_phone",
                "policy_hash",
                "submitted_at",
            ):
                setattr(live, field, getattr(row, field))
            db.delete(row)
            row = live
        row.approved_source = config.source
    row.status = "approved" if config else "failed"
    row.version = version + 1
    row.reviewed_at = now()
    row.note = error
    if config:
        enqueue_once(
            db,
            operator_id,
            secrets.token_hex(16),
            source=config.source,
            purpose="inventory",
            pull_trigger="activation",
            config_version=row.version,
        )

    # Attribute the automatic outcome to the triggering save, never to a fictitious reviewer.
    saved = db.scalar(
        select(Audit)
        .where(
            Audit.object_id == operator_id,
            Audit.action.in_(["charging_interface.submit", "charging_interface.submit_change"]),
        )
        .order_by(Audit.id.desc())
        .limit(1)
    )
    if saved and saved.detail.get("version") == version:
        db.add(
            Audit(
                user_id=saved.user_id,
                action="charging_interface.auto_enable"
                if config
                else "charging_interface.auto_fail",
                object_id=operator_id,
                detail={"version": row.version, "automatic": True, "note": error},
            )
        )


def complete_verification(db, task, config=None):
    """Only the current verification lease may switch the live binding."""
    db.flush()
    row = db.get(ChargingInterfaceChange, task.operator_id) or db.get(
        ChargingInterface, task.operator_id
    )
    if row and row.status == "pending" and row.version == task.config_version:
        finish(db, row, config=config, error=task.error)


def schedule_verification(db, operator, row):
    from app.sync import enqueue_once

    if not operator.enabled or not row or row.status != "pending":
        return
    task = pending_verification(db, row)
    if task and task.status in {"pending", "running", "retry"}:
        return
    if task and task.status == "failed":
        # A final worker lease can expire without executing the normal failure callback.
        finish(db, row, error=task.error or "校验未完成，请重新保存配置。")
        return
    config = candidate(row)
    if not config:
        # Keep the sealed inputs editable. Recheck locally when deployment settings change.
        return
    try:
        check_binding(db, config)
        # A successful task left by the former manual flow may be stale. Verify it afresh.
        enqueue_once(
            db,
            operator.id,
            secrets.token_hex(16),
            source=config.source,
            purpose="verify",
            pull_trigger="verification",
            config_version=row.version,
        )
        row.policy_hash = policy_hash(config)
    except ChargingSyncError as exc:
        if exc.code != "active":
            finish(db, row, error=str(exc))
        # A busy source will be picked up by the worker after its current task.


def resume_pending():
    """Recover old pending saves, delayed authorizations and interrupted verifications."""
    with SessionLocal() as db:
        ids = db.scalars(
            select(ChargingInterface.operator_id)
            .where(ChargingInterface.status == "pending")
            .union(
                select(ChargingInterfaceChange.operator_id).where(
                    ChargingInterfaceChange.status == "pending"
                )
            )
        ).all()
    for operator_id in ids:
        with SessionLocal.begin() as db:
            operator = db.get(Operator, operator_id, with_for_update={"skip_locked": True})
            if operator:
                row = db.get(ChargingInterfaceChange, operator_id) or db.get(
                    ChargingInterface, operator_id
                )
                schedule_verification(db, operator, row)
