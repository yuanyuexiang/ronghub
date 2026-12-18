"""Consistent display and filter labels for committed audit actions."""

OPERATION_TYPES = {
    "create": ("新增", ("annual_create", "standard_create", "standard_draft_create")),
    "update": ("修改", ("edit", "save", "change", "standard_draft_edit", "preference")),
    "status": ("启停", ("availability", "standard_availability", "pause")),
    "verify": ("校验", ()),
    "delete": ("删除", ("remove", "standard_draft_delete")),
    "submit": ("提交", ()),
    "withdraw": ("撤回", ()),
    "review": ("审核", ()),
    "batch_review": ("批量审核", ()),
    "approve": ("审核通过", ()),
    "reject": ("驳回", ()),
    "publish": ("发布", ("standard_draft_finalize",)),
    "delist": ("下架", ()),
    "export": ("导出", ("notice_export",)),
    "download": ("下载", ()),
    "archive": ("归档", ("standard_archive",)),
    "close": ("关闭", ()),
    "reply": ("回复", ()),
    "return": ("退回", ()),
    "assign": ("下发", ()),
    "adjust": ("调整金额", ()),
    "disburse": ("登记发放", ("record_disbursement",)),
    "enqueue": ("同步", ()),
    "login": ("登录", ()),
    "logout": ("退出", ()),
    "seed": ("初始化", ("content",)),
    "reset": ("重置", ()),
    "recover": ("找回", ()),
    "acknowledge": ("确认", ()),
    "accept": ("接收", ()),
    "supersede": ("替换", ()),
    "confirm": ("确认变更", ()),
    "request": ("发起验证", ("start", "new")),
}
TYPE_BY_VERB = {
    verb: label for key, (label, aliases) in OPERATION_TYPES.items() for verb in (key, *aliases)
}

MENU_PATHS = {
    "account": "权限管理-账号管理",
    "accounts": "权限管理-账号管理",
    "role": "权限管理-角色管理",
    "roles": "权限管理-角色管理",
    "staff_application": "权限管理-账号管理",
    "registration": "场站信息管理-场站运营商管理",
    "company": "场站信息管理-场站运营商管理",
    "application": "场站信息管理-接入管理",
    "applications": "场站信息管理-接入管理",
    "station": "场站信息管理-场站数据同步与场站信息查询",
    "stations": "场站信息管理-场站数据同步与场站信息查询",
    "sync": "场站信息管理-场站数据同步与场站信息查询",
    "charging_interface": "场站信息管理-接口配置",
    "inspection": "智慧安全监管-巡检任务管理",
    "inspections": "智慧安全监管-巡检任务管理",
    "hazard": "智慧安全监管-隐患督办管理",
    "hazards": "智慧安全监管-隐患督办管理",
    "subsidy": "补贴管理-补贴申请记录",
    "daily-energy": "补贴管理-电量数据",
    "ratings": "星级评价管理-企业申报",
    "rating": "星级评价管理-企业申报",
    "alerts": "预警中心-告警配置",
    "alert": "预警中心-告警配置",
    "auth": "登录",
    "login": "登录",
    "logout": "登录",
    "password": "登录",
    "phone": "登录",
    "presentation": "系统初始化",
}

# Use the actual destination for actions in a secondary menu.
ACTION_CONTEXTS = {
    "ratings.process.export": ("星级评价管理-评审过程管理", "星级评审过程"),
    "ratings.applications.export": ("星级评价管理-企业申报", "星级申报记录"),
    "subsidy.statistics.export": ("补贴管理-运营商充电及补贴统计分析", "补贴统计"),
    "subsidy.device_days.export": ("补贴管理-电量数据", "设备日电量"),
    "subsidy.ledger.export": ("补贴管理-补贴明细", "补贴明细"),
    "subsidy.process.export": ("补贴管理-补贴申请记录", "补贴办理过程"),
    "content.operator-notices.export": ("信息发布-自定义通知发布", "运营商通知"),
    "content.notice-records.export": ("信息发布-自定义通知发布", "通知记录"),
    "content.notice_export": ("信息发布-自定义通知发布", "通知记录"),
}

SUBJECTS = {
    "account": "账号",
    "role": "角色",
    "staff_application": "账号申请",
    "company": "运营商",
    "registration": "运营商入驻申请",
    "applications": "场站接入申请",
    "stations": "场站台账",
    "sync": "场站数据",
    "charging_interface": "主动拉取配置",
    "inspections": "巡检任务",
    "hazards": "隐患督办记录",
    "subsidy": "补贴申请",
    "daily-energy": "电量日汇总",
    "ratings": "星级申报",
    "alerts": "告警记录",
    "statistics": "统计报表",
    "orders": "充电订单",
    "content": "发布信息",
    "audits": "操作日志",
    "password": "密码",
    "phone": "手机号",
    "presentation": "展示数据",
}


def audit_labels(action, fallback_menu, object_id, detail):
    prefix, _, _ = action.partition(".")
    verb = action.rsplit(".", 1)[-1]
    operation_type = TYPE_BY_VERB.get(verb, "其他操作")
    menu, subject = ACTION_CONTEXTS.get(
        action, (MENU_PATHS.get(prefix, fallback_menu), SUBJECTS.get(prefix, fallback_menu))
    )
    if prefix == "ratings" and verb.startswith("standard_"):
        menu, subject = "星级评价管理-评价标准管理", "评价标准"
    if action.startswith("subsidy.policy."):
        menu, subject = "补贴管理-补贴配置", "补贴政策"
    if action.startswith("inspections.plan."):
        menu, subject = "智慧安全监管-巡检计划管理", "巡检计划"

    summary = f"{operation_type}{subject}"
    if operation_type in {"登录", "退出", "其他操作"}:
        summary = operation_type
    if action in {"charging_interface.auto_enable", "charging_interface.auto_fail"}:
        operation_type = "校验"
        summary = "自动校验通过并启用主动拉取" if verb == "auto_enable" else "主动拉取自动校验失败"
    if action == "account.update":
        before = detail.get("before") or {}
        after = detail.get("after") or {}
        if before.get("role_profile_id") != after.get("role_profile_id"):
            summary = "变更账号关联角色"
    if object_id is not None:
        summary += f" #{object_id}"
    count = detail.get("rows")
    if type(count) is int and count >= 0:
        summary += f" · {count:,} 条"
    return menu, operation_type, summary
