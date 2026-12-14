"""Project the inbox from current business records and committed action histories."""

from sqlalchemy import String, and_, case, cast, false, func, literal, select, union_all
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import aliased

from app import content, scopes
from app.authorization import permissions
from app.models import (
    AlertEvent,
    AlertNotice,
    AlertRule,
    ApprovalAction,
    Article,
    ArticleReply,
    Audit,
    ChargingInterface,
    ChargingInterfaceChange,
    ChargingPushChange,
    ChargingPushChannel,
    HazardAction,
    HazardCase,
    InboxRead,
    InspectionAction,
    InspectionTask,
    Operator,
    RatingAction,
    RatingApplication,
    Registration,
    RegistrationAction,
    StaffApplication,
    Station,
    StationApplication,
    SubsidyAction,
    SubsidyClaim,
)


def entry(
    target,
    record,
    title,
    subject,
    stamp,
    *,
    task=False,
    urgent=False,
    event=None,
    note="",
    application_kind=None,
):
    # Task keys follow the business record. Message keys follow immutable events.
    prefix = f"{target}:" if event is None else f"{target}:event:"
    key = literal(prefix) + cast(record if event is None else event, String)
    return select(
        key.label("key"),
        literal(target).label("target"),
        record.label("record_id"),
        cast(application_kind, String).label("application_kind"),
        cast(title, String).label("title"),
        cast(subject, String).label("subject"),
        cast(note, String).label("note"),
        stamp.label("occurred_at"),
        (literal(task) if isinstance(task, bool) else task).label("task"),
        (literal(urgent) if isinstance(urgent, bool) else urgent).label("urgent"),
    )


def station_task(user, record, target, title, condition, *, subject=None, stamp=None, urgent=False):
    return (
        entry(
            target,
            record.id,
            title,
            Station.name if subject is None else subject,
            record.created_at if stamp is None else stamp,
            task=True,
            urgent=urgent,
            application_kind=record.kind if record is StationApplication else None,
        )
        .select_from(record)
        .join(Station, Station.id == record.station_id)
        .where(condition, Station.id.in_(scopes.station_ids(user)))
    )


def results(user, record, action, foreign_key, target, titles):
    return (
        entry(
            target,
            record.id,
            case(titles, value=action.action),
            Station.name,
            action.created_at,
            event=action.id,
            note=func.left(action.comment, 300),
        )
        .select_from(action)
        .join(record, record.id == foreign_key)
        .join(Station, Station.id == record.station_id)
        .where(
            action.action.in_(titles),
            action.created_at >= user.inbox_since,
            record.operator_id == user.operator_id,
            Station.id.in_(scopes.station_ids(user)),
        )
    )


def regulation(user, has):
    if scopes.districts(user) is None:
        if has("sync.read", "sync.write", "applications.review"):
            for model, target, title in (
                (ChargingInterfaceChange, "charging_interface", "拉取配置变更待审核"),
                (ChargingPushChange, "charging_push", "推送配置变更待审核"),
            ):
                statuses = ("pending", "testing") if model is ChargingPushChange else ("pending",)
                yield (
                    entry(
                        target,
                        model.operator_id,
                        title,
                        Operator.name,
                        model.submitted_at,
                        task=True,
                    )
                    .select_from(model)
                    .join(Operator, Operator.id == model.operator_id)
                    .where(model.status.in_(statuses))
                )
            yield (
                entry(
                    "charging_interface",
                    ChargingInterface.operator_id,
                    "接口接入待审核",
                    Operator.name,
                    ChargingInterface.submitted_at,
                    task=True,
                )
                .select_from(ChargingInterface)
                .join(Operator, Operator.id == ChargingInterface.operator_id)
                .where(ChargingInterface.status == "pending")
            )
            yield (
                entry(
                    "charging_push", ChargingPushChannel.operator_id, "推送接入待审核",
                    Operator.name, ChargingPushChannel.submitted_at, task=True,
                )
                .select_from(ChargingPushChannel)
                .join(Operator, Operator.id == ChargingPushChannel.operator_id)
                .where(ChargingPushChannel.status == "pending")
            )
        if has("accounts.manage"):
            yield entry(
                "staff",
                StaffApplication.id,
                "人员账号待审核",
                func.coalesce(StaffApplication.username, StaffApplication.applicant_name),
                StaffApplication.created_at,
                task=True,
            ).where(StaffApplication.status == "pending")
        if has("companies.read", "registrations.read", "registrations.review"):
            yield entry(
                "registration",
                Registration.id,
                "企业入驻待审核",
                Registration.company_name,
                Registration.created_at,
                task=True,
            ).where(Registration.status == "submitted")
    if has("applications.read", "applications.review"):
        yield station_task(
            user,
            StationApplication,
            "application",
            case(
                {
                    "access": "场站接入待审核",
                    "change": "场站变更待审核",
                    "acceptance": "竣工验收待审核",
                    "commission": "投运申请待审核",
                    "decommission": "核销申请待审核",
                },
                value=StationApplication.kind,
                else_="场站申请待审核",
            ),
            StationApplication.status == "submitted",
            stamp=StationApplication.updated_at,
        )
    if has("subsidy.read"):
        if has("subsidy.review"):
            yield station_task(
                user,
                SubsidyClaim,
                "subsidy",
                "补贴申请待审核",
                SubsidyClaim.status == "submitted",
            )
        if has("subsidy.disburse"):
            yield station_task(
                user,
                SubsidyClaim,
                "subsidy",
                "补贴待登记发放",
                SubsidyClaim.status == "approved",
            )
    if has("inspections.read") and (has("inspections.return") or has("inspections.close")):
        yield station_task(
            user,
            InspectionTask,
            "inspection",
            "巡检反馈待复核",
            InspectionTask.status == "replied",
            subject=InspectionTask.title,
            urgent=InspectionTask.severity == "major",
        )
    if has("hazards.read", "hazards.close"):
        yield station_task(
            user,
            HazardCase,
            "hazard",
            "隐患反馈待处理",
            and_(HazardCase.status == "tracking", HazardCase.progress == "completed"),
            subject=HazardCase.title,
            urgent=HazardCase.severity == "major",
        )
    if has("alerts.read"):
        yield alert_entries(user, can_acknowledge=has("alerts.acknowledge"))


def association(user, has):
    if has("ratings.read", "ratings.review"):
        yield station_task(
            user,
            RatingApplication,
            "rating",
            "星级申报待评审",
            RatingApplication.status == "submitted",
        )
    if has("ratings.read", "ratings.publish"):
        yield station_task(
            user,
            RatingApplication,
            "rating",
            "星级评价待公示",
            RatingApplication.status == "reviewed",
        )


def operator(user, has):
    if has("applications.read"):
        interface_results = {
            "charging_interface.approve_change": "拉取配置变更已通过",
            "charging_interface.reject_change": "拉取配置变更已退回",
            "charging_interface.approve": "接口接入已启用",
            "charging_interface.reject": "接口接入申请已退回",
            "charging_interface.pause": "接口接入已暂停",
        }
        push_results = {
            "charging_push.approve_change": "推送配置变更已通过",
            "charging_push.reject_change": "推送配置变更已退回",
            "charging_push.test_change": "推送变更联调已开通",
            "charging_push.open_test": "推送联调已开通",
            "charging_push.activate": "正式推送已启用",
            "charging_push.reject": "推送接入申请已退回",
            "charging_push.pause": "推送接入已暂停",
            "charging_push.resume": "推送接入已恢复",
        }
        yield (
            entry(
                "charging_push", Operator.id, case(push_results, value=Audit.action),
                Operator.name, Audit.created_at, event=Audit.id,
            )
            .select_from(Audit)
            .join(Operator, Operator.id == Audit.object_id)
            .where(
                Audit.action.in_(push_results), Audit.created_at >= user.inbox_since,
                Operator.id == user.operator_id,
            )
        )
        yield (
            entry(
                "charging_interface", Operator.id, case(interface_results, value=Audit.action),
                Operator.name, Audit.created_at, event=Audit.id,
            )
            .select_from(Audit)
            .join(Operator, Operator.id == Audit.object_id)
            .where(
                Audit.action.in_(interface_results),
                Audit.created_at >= user.inbox_since,
                Operator.id == user.operator_id,
            )
        )
        yield results(
            user,
            StationApplication,
            ApprovalAction,
            ApprovalAction.application_id,
            "application",
            {"approve": "场站申请审核通过", "reject": "场站申请被驳回"},
        )
    if has("subsidy.read"):
        yield results(
            user,
            SubsidyClaim,
            SubsidyAction,
            SubsidyAction.claim_id,
            "subsidy",
            {
                "approve": "补贴申请已审定",
                "reject": "补贴申请被驳回",
                "record_disbursement": "补贴已登记发放",
            },
        )
    if has("ratings.read"):
        yield results(
            user,
            RatingApplication,
            RatingAction,
            RatingAction.application_id,
            "rating",
            {
                "reject": "星级申报被驳回",
                "publish": "星级评价结果已公示",
                "delist": "场站星级已摘牌",
            },
        )
    if has("inspections.read"):
        if has("inspections.reply"):
            yield station_task(
                user,
                InspectionTask,
                "inspection",
                case(
                    (InspectionTask.status == "returned", "巡检任务退回补充"),
                    else_="巡检任务待反馈",
                ),
                and_(
                    InspectionTask.status.in_(["assigned", "returned"]),
                    InspectionTask.operator_id == user.operator_id,
                ),
                subject=InspectionTask.title,
                urgent=InspectionTask.severity == "major",
            )
        yield results(
            user,
            InspectionTask,
            InspectionAction,
            InspectionAction.task_id,
            "inspection",
            {"close": "巡检任务已关闭"},
        )
    if has("hazards.read"):
        if has("hazards.reply"):
            yield station_task(
                user,
                HazardCase,
                "hazard",
                "隐患督办待整改反馈",
                and_(
                    HazardCase.status == "tracking",
                    HazardCase.progress != "completed",
                    HazardCase.operator_id == user.operator_id,
                ),
                subject=HazardCase.title,
                urgent=HazardCase.severity == "major",
            )
        yield results(
            user,
            HazardCase,
            HazardAction,
            HazardAction.case_id,
            "hazard",
            {"close": "隐患督办已销号"},
        )


def alert_entries(user, *, can_acknowledge):
    newer = aliased(AlertNotice)
    task = (
        and_(AlertEvent.status == "active", AlertEvent.acknowledged_at.is_(None))
        if can_acknowledge
        else false()
    )
    message = AlertNotice.phase == "recovered" if can_acknowledge else literal(True)
    return (
        entry(
            "alert",
            AlertEvent.id,
            case(
                (AlertEvent.status == "recovered", "告警已恢复"),
                (task, "告警待确认"),
                else_="告警通知",
            ),
            func.concat(Station.name, " · ", AlertRule.name),
            AlertNotice.created_at,
            task=task,
            urgent=AlertNotice.phase.in_(["level_severe", "level_critical"]),
            event=AlertNotice.id,
        )
        .select_from(AlertNotice)
        .join(AlertEvent, AlertEvent.id == AlertNotice.event_id)
        .join(AlertRule, AlertRule.id == AlertEvent.rule_id)
        .join(Station, Station.id == AlertEvent.station_id)
        .where(
            Station.id.in_(scopes.station_ids(user)),
            ~select(newer.id)
            .where(newer.event_id == AlertNotice.event_id, newer.id > AlertNotice.id)
            .exists(),
            task | (message & (AlertNotice.created_at >= user.inbox_since)),
        )
    )


def articles(user, has):
    actionable = user.role == "operator" and has("content.reply")
    if actionable:
        replied = (
            select(ArticleReply.id)
            .where(
                ArticleReply.article_id == Article.id,
                ArticleReply.operator_id == user.operator_id,
            )
            .exists()
        )
        yield content.visible(
            entry(
                "notice",
                Article.id,
                "监管通知待回复",
                Article.title,
                Article.published_at,
                task=True,
            ),
            user,
        ).where(Article.kind == "notice", Article.requires_reply, ~replied)
    yield content.visible(
        entry(
            "notice",
            Article.id,
            case((Article.kind == "notice", "新监管通知"), else_="新公告"),
            Article.title,
            Article.published_at,
        ),
        user,
    ).where(
        Article.kind.in_(["notice", "announcement"]),
        Article.published_at >= user.inbox_since,
        Article.created_by != user.id,
        ~Article.requires_reply if actionable else True,
    )
    if user.role == "regulator" and has("content.manage") and scopes.districts(user) is None:
        yield (
            entry(
                "notice",
                Article.id,
                "收到企业通知回复",
                func.concat(Article.title, " · ", Operator.name),
                ArticleReply.created_at,
                event=ArticleReply.id,
            )
            .select_from(ArticleReply)
            .join(Article, Article.id == ArticleReply.article_id)
            .join(Operator, Operator.id == ArticleReply.operator_id)
            .where(Article.created_by == user.id, ArticleReply.created_at >= user.inbox_since)
        )


def entries(db, user):
    grants = permissions(db, user)

    def has(*capabilities):
        return grants.issuperset(capabilities)

    by_role = {"regulator": regulation, "association": association, "operator": operator}
    queries = list(by_role[user.role](user, has)) if user.role in by_role else []
    if has("content.read"):
        queries.extend(articles(user, has))
    queries.extend(
        [
            entry(
                "staff_account",
                StaffApplication.id,
                "人员账号已开通",
                "可在账号安全中管理登录信息",
                StaffApplication.reviewed_at,
            ).where(
                StaffApplication.user_id == user.id,
                StaffApplication.status == "approved",
                StaffApplication.reviewed_at >= user.inbox_since,
            ),
            entry(
                "enterprise_account",
                Registration.id,
                "企业入驻审核通过",
                Registration.company_name,
                RegistrationAction.created_at,
                event=RegistrationAction.id,
            )
            .select_from(RegistrationAction)
            .join(Registration, Registration.id == RegistrationAction.registration_id)
            .where(
                Registration.user_id == user.id,
                Registration.status == "approved",
                RegistrationAction.action == "registration.approve",
                RegistrationAction.created_at >= user.inbox_since,
            ),
        ]
    )
    return union_all(*queries).cte("inbox_entries")


def unread(rows, user):
    return (
        ~select(InboxRead.message_key)
        .where(
            InboxRead.user_id == user.id,
            InboxRead.message_key == rows.c.key,
        )
        .exists()
    )


def read_messages(db, user, key=None):
    rows = entries(db, user)
    messages = select(literal(user.id), rows.c.key).where(~rows.c.task, unread(rows, user))
    if key is not None:
        messages = messages.where(rows.c.key == key)
    marked = (
        insert(InboxRead)
        .from_select(["user_id", "message_key"], messages)
        .on_conflict_do_nothing()
        .returning(InboxRead.message_key)
        .cte("marked")
    )
    count = db.scalar(select(func.count()).select_from(marked))
    db.commit()
    return count
