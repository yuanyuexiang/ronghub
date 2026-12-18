import type { ApiSchemas } from "../lib/typed-api";

const actions: Record<string, string> = {
  submit: "提交配置",
  submit_change: "提交变更",
  verify: "发起校验",
  auto_enable: "自动校验通过并启用",
  auto_fail: "自动校验失败",
  approve: "通过并启用",
  approve_change: "变更通过",
  reject: "退回申请",
  reject_change: "退回变更",
  test_change: "变更联调",
  pause: "暂停",
  resume: "恢复",
  activate: "启用正式推送",
  open_test: "开通联调",
};
const fields: Record<string, string> = {
  base_url: "接口地址",
  client_operator_id: "调用方编号",
  upstream_operator_id: "上游编号",
  contact_phone: "联系电话",
  contact_name: "对接人",
  methods: "推送类型",
  operator_secret: "运营商密钥",
  sig_secret: "签名密钥",
  data_secret: "数据加密密钥",
  data_iv: "初始化向量",
};

export function changedFields(keys: string[]) {
  return keys
    .map((field) => fields[field])
    .filter(Boolean)
    .join("、");
}

export function ConfigEvents({
  events,
  pull = false,
}: {
  pull?: boolean;
  events?: ApiSchemas["ConfigEvent"][];
}) {
  const rows = events?.filter((event) => actions[event.action]);
  if (!rows?.length) return null;
  return (
    <details className="charging-events">
      <summary>{pull ? "配置变更与校验记录" : "配置变更与审核记录"}</summary>
      <ol>
        {rows.map((event, index) => (
          <li key={index}>
            <time>
              {new Date(event.created_at).toLocaleString("zh-CN", {
                timeZone: "Asia/Shanghai",
                hour12: false,
              })}
            </time>
            <strong>
              V{event.version} · {pull && event.action === "submit" ? "保存配置"
                : pull && event.action === "submit_change" ? "保存变更" : actions[event.action]}
            </strong>
            <span>{event.note || changedFields(event.fields)}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
