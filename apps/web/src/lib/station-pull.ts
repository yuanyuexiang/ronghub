import type { ApiSchemas } from "./typed-api";

type Pull = ApiSchemas["StationPullSummary"];

const triggers: Record<string, string> = {
  activation: "自动启用",
  verification: "配置校验",
  callback: "推送补拉",
  scheduled: "定时同步",
  operator: "运营商手动",
  regulator: "监管端手动",
};
export function pullTrigger(trigger?: string | null) {
  return triggers[trigger ?? ""] ?? "未记录";
}

export function pullMode(pull: Pull) {
  if (pull.pull_mode === "incremental") return "增量同步";
  if (pull.pull_mode === "full") return "全量拉取";
  return "未记录";
}

export function pullTime(time: string) {
  return new Date(time).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
}

export function queryStart(pull: Pull) {
  if (pull.pull_mode === "full") return "不限时间";
  return pull.query_since ? pullTime(pull.query_since) : "未记录";
}

// A filtered or malformed response still contains rows. Never call it an empty delta.
export function emptyPull(pull: Pull) {
  const result = pull.result;
  if (result?.stations !== 0 || result.excluded || result.invalid) return "";
  if (pull.pull_mode === "incremental") return "未发现变更";
  if (pull.pull_mode === "full")
    return "返回 0 座场站，已保留原台账，请核对供数范围";
  return "本次未返回场站";
}

export function inventoryResult(pull: Pull) {
  const {
    stations,
    stations_created: added,
    stations_updated: updated,
    excluded,
    invalid,
  } = pull.result ?? {};
  if (stations == null) return "—";
  return (
    emptyPull(pull) ||
    [
      "处理 " + stations + " 站",
      added != null && "新增 " + added,
      updated != null && "更新 " + updated,
      !!excluded && "范围外 " + excluded,
      !!invalid && "无效 " + invalid,
    ]
      .filter(Boolean)
      .join(" · ")
  );
}
