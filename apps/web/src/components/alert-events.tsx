"use client";

import { useInboxTarget } from "./business-view-context";
import { useEffect, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
import { useCapability } from "./permissions";
import { Pager, QueryBar, RowLink, TableToolbar } from "./list-kit";
import { AlertPanel } from "./alert-panel";
import type { LeaveGuardRegistrar } from "./business-workspace";

type Row = ApiSchemas["AlertQueueItem"];
type Category =
  | "station_metric"
  | "device_charging"
  | "device_offline"
  | "device_fault"
  | "energy_power"
  | "unconnected_device";
const TABS: [Category, string][] = [
  ["station_metric", "场站指标告警"],
  ["device_charging", "设备充电告警"],
  ["device_offline", "设备离线告警"],
  ["device_fault", "设备故障告警"],
  ["energy_power", "电量功率异常"],
  ["unconnected_device", "未接入设备上报"],
];
const REASONS: Record<string, string> = {
  device_temperature: "设备过温",
  device_current: "设备过流",
  device_leakage: "设备漏电",
  offline_minutes: "设备离线超时",
  station_utilization: "场站利用率异常",
  station_fault: "场站故障率超限",
  station_offline: "场站离线率超限",
  connector_temperature: "枪线温度异常",
  temperature: "枪线温度异常",
  voltage: "充电电压异常",
  current: "充电电流异常",
  output_power: "输出功率不足",
  power: "功率异常",
  energy: "电量异常",
  leakage: "设备漏电",
};
const DEVICE_LEVELS: Record<string, string> = { general: "一般", severe: "严重", critical: "紧急" };
const stamp = (value: string | null | undefined) =>
  value
    ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })
    : "—";
const reason = (row: Row) =>
  REASONS[row.rule_snapshot.metric] ?? REASONS[row.rule_snapshot.code] ?? "指标异常";
const sms = (row: Row) =>
  row.sms_plan_status === "simulated" ? "已模拟" : row.sms_plan_status ? "未发送" : "—";
const [terminalName, terminalCode] = [
  (row: Row) => row.target.split("/")[0] || row.target,
  (row: Row) => row.target,
];

/** Columns per prototype board, keyed by alert category. */
function columns(category: Category): [string, (row: Row, index: number) => React.ReactNode][] {
  const notices: [string, (row: Row) => React.ReactNode][] = [
    ["是否站内通知", (r) => (r.in_app_notice_at ? "是" : "否")],
    ["是否短信通知", sms],
    ["短信通知时间", () => "—"],
    ["短信通知号码", () => "—"],
  ];
  const seq: [string, (row: Row, index: number) => React.ReactNode] = ["序号", (_r, i) => i];
  switch (category) {
    case "station_metric":
      return [
        ["场站名称", (r) => r.station_name],
        ["告警原因", reason],
        ["告警时间", (r) => stamp(r.opened_at)],
        ...notices,
      ];
    case "device_charging":
      return [
        seq,
        ["终端名称", terminalName],
        ["终端编码", terminalCode],
        ["归属场站", (r) => r.station_name],
        ["运营商", (r) => r.operator_name],
        ["告警级别", (r) => DEVICE_LEVELS[r.configuration_evidence?.current_level ?? ""] ?? "—"],
        ["告警原因", reason],
        ["告警时间", (r) => stamp(r.opened_at)],
        ["告警恢复时间", (r) => stamp(r.recovered_at)],
        ...notices,
      ];
    case "device_offline":
      return [
        seq,
        ["电桩名称", terminalName],
        ["电桩编码", terminalCode],
        ["归属场站", (r) => r.station_name],
        ["运营商", (r) => r.operator_name],
        ["离线发生时间", (r) => stamp(r.opened_at)],
        ["异常变位状态", () => "—"],
        ["离线恢复时间", (r) => stamp(r.recovered_at)],
        ["异常状态", (r) => (
          <>
            {r.recovered_at ? "已恢复" : "持续离线"}
            {r.acknowledged_at && <small className="muted"> · 已人工确认</small>}
          </>
        )],
        ["离线时长（分钟）", (r) => Number(r.last_value).toLocaleString("zh-CN", { maximumFractionDigits: 1 })],
        ...notices,
      ];
    case "device_fault":
      return [
        seq,
        ["终端名称", terminalName],
        ["终端编码", terminalCode],
        ["归属场站", (r) => r.station_name],
        ["告警时间", (r) => stamp(r.opened_at)],
        ["变位状态", () => "—"],
        ["告警码", (r) => r.rule_snapshot.code],
        ["告警事项", reason],
        ["告警恢复时间", (r) => stamp(r.recovered_at)],
        ...notices,
      ];
    case "energy_power":
      return [
        seq,
        ["终端名称", terminalName],
        ["终端编码", terminalCode],
        ["归属场站", (r) => r.station_name],
        ["运营商", (r) => r.operator_name],
        ["告警原因", reason],
        ["告警时间", (r) => stamp(r.opened_at)],
        ...notices,
      ];
    default:
      return [
        seq,
        ["电桩名称", terminalName],
        ["电桩编码", terminalCode],
        ["归属场站", (r) => r.station_name],
        ["运营商", (r) => r.operator_name],
        ["上报时间", (r) => stamp(r.opened_at)],
        ...notices,
      ];
  }
}

const initial = {
  q: "",
  start: "",
  end: "",
  status: "",
  acknowledged: "",
  record_id: "",
  metric: "",
};
/**
 * Prototype 告警原因 options per tab, keyed by the rule metric events are frozen under.
 * Fault, energy/power and unconnected-device events have no metric source yet.
 */
const TAB_REASONS: Partial<Record<Category, [string, string][]>> = {
  station_metric: [
    ["station_utilization", "场站利用率异常"],
    ["station_fault", "场站故障率超限"],
    ["station_offline", "场站离线率超限"],
  ],
  device_charging: [
    ["device_temperature", "设备过温"],
    ["device_current", "设备过流"],
    ["device_leakage", "设备漏电"],
  ],
  device_offline: [["offline_minutes", "设备离线超时"]],
};
// Unsubmitted conditions survive a visit to 告警配置 and back, as before the rework.
const remembered = { category: "station_metric" as Category, draft: initial, query: initial };

/** Prototype JGItHxARf … qcJ74pMdE 告警数据: one tab per alert category. */
export function AlertEvents({
  csrf,
  registerLeaveGuard,
  active = true,
}: {
  csrf: string;
  registerLeaveGuard?: LeaveGuardRegistrar;
  /** False while another alert view is shown; returning refreshes the list. */
  active?: boolean;
}) {
  const [detailId, setDetailId] = useState<number | null>(null);
  const [reload, setReload] = useState(0);
  const revision = usePageRefresh();
  const canExport = useCapability("alerts.export", "statistics.export");
  const [category, setCategory] = useState<Category>(remembered.category);
  const [draft, setDraft] = useState(remembered.draft);
  const [query, setQuery] = useState(remembered.query);
  useEffect(() => {
    Object.assign(remembered, { category, draft, query });
  }, [category, draft, query]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [data, setData] = useState<{ items: Row[]; total: number } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const range = {
    start_at: query.start ? `${query.start}T00:00:00+08:00` : undefined,
    end_at: query.end
      ? new Date(new Date(`${query.end}T00:00:00+08:00`).getTime() + 86400000).toISOString()
      : undefined,
  };
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setBusy(true);
    setError("");
    typedApi
      .GET("/api/v1/alerts", {
        params: {
          query: {
            category,
            q: query.q,
            ...range,
            status: query.status || undefined,
            acknowledged:
              query.acknowledged === "" ? undefined : query.acknowledged === "true",
            record_id: query.record_id ? Number(query.record_id) : undefined,
            metric: query.metric || undefined,
            page,
            page_size: pageSize,
          },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "告警数据读取失败"));
        setData(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "告警数据读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
    // range derives from query
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category, query, page, pageSize, revision, reload, active]);
  useInboxTarget("alert", setDetailId);
  const cols = columns(category);
  return (
    <>
    {detailId !== null && (
      <AlertPanel
        role="regulator"
        csrf={csrf}
        view="events"
        focusEvent={detailId}
        onDetailClose={() => {
          setDetailId(null);
          setReload((n) => n + 1);
        }}
        onEventChanged={() => setReload((n) => n + 1)}
        registerLeaveGuard={registerLeaveGuard}
      />
    )}
    <section className="business-stack alert-events" aria-label="告警数据" hidden={detailId !== null}>
      <div className="alert-category-tabs" role="tablist" aria-label="告警类别">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={category === key}
            className={category === key ? "active" : undefined}
            onClick={() => {
              // Reasons differ per tab, so a chosen reason does not carry over.
              if (category === key) return;
              setCategory(key);
              setData(null);
              setDraft({ ...draft, metric: "" });
              setQuery({ ...draft, metric: "" });
              setPage(1);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="panel record-list">
      <QueryBar
        busy={busy}
        searchLabel="查询告警记录"
        resetLabel="重置告警筛选"
        onSearch={() => {
          setPage(1);
          setQuery({ ...draft });
        }}
        onReset={() => {
          setDraft(initial);
          setQuery(initial);
          setPage(1);
        }}
        more={
          <>
            <label>
              告警编号
              <input
                aria-label="告警检索编号"
                type="number"
                min={1}
                value={draft.record_id}
                onChange={(e) => setDraft({ ...draft, record_id: e.target.value })}
              />
            </label>
            <label>
              告警状态
              <select
                aria-label="告警筛选状态"
                value={draft.status}
                onChange={(e) => setDraft({ ...draft, status: e.target.value })}
              >
                <option value="">全部</option>
                <option value="active">持续异常</option>
                <option value="recovered">已恢复</option>
              </select>
            </label>
            <label>
              人工确认
              <select
                aria-label="告警筛选确认"
                value={draft.acknowledged}
                onChange={(e) => setDraft({ ...draft, acknowledged: e.target.value })}
              >
                <option value="">全部</option>
                <option value="false">未确认</option>
                <option value="true">已确认</option>
              </select>
            </label>
          </>
        }
      >
        <label>
          场站名称
          <input
            aria-label="告警检索名称"
            placeholder="请输入场站名称"
            value={draft.q}
            maxLength={150}
            onChange={(e) => setDraft({ ...draft, q: e.target.value })}
          />
        </label>
        {TAB_REASONS[category] && (
          <label>
            告警原因
            <select
              aria-label="告警原因"
              value={draft.metric}
              onChange={(e) => setDraft({ ...draft, metric: e.target.value })}
            >
              <option value="">全部</option>
              {TAB_REASONS[category]!.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="query-range">
          <span className="query-range-label">告警时间</span>
          <input aria-label="告警开始日期" type="date" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
          <em>至</em>
          <input aria-label="告警结束日期" type="date" value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} />
        </div>
      </QueryBar>
      {canExport && (
        <TableToolbar>
          <button
            type="button"
            className="outline"
            aria-label="导出告警CSV"
            disabled={busy}
            onClick={() =>
              void typedApi
                .GET("/api/v1/alerts/export", {
                  params: {
                    query: {
                      category,
                      q: query.q,
                      // Export needs a bounded window: default to the last 30 days.
                      start_at:
                        range.start_at ?? new Date(Date.now() - 30 * 86400000).toISOString(),
                      end_at: range.end_at ?? new Date().toISOString(),
                      status: query.status || undefined,
                      acknowledged:
                        query.acknowledged === "" ? undefined : query.acknowledged === "true",
                      record_id: query.record_id ? Number(query.record_id) : undefined,
                      metric: query.metric || undefined,
                    },
                  },
                  parseAs: "blob",
                  cache: "no-store",
                })
                .then(({ data, error }) => {
                  if (!data) throw new Error(apiError(error, "告警导出失败"));
                  const url = URL.createObjectURL(data as unknown as Blob);
                  const link = document.createElement("a");
                  link.href = url;
                  link.download = "ronghub-alert-events.csv";
                  link.click();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                })
                .catch((e) => setError(e instanceof Error ? e.message : "告警导出失败"))
            }
          >
            导出
          </button>
          <span className="table-toolbar-note">短信服务未接入，短信记录仅显示模拟状态</span>
        </TableToolbar>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="table-wrap">
        <table className="fit-table">
          <thead>
            <tr>
              {cols.map(([title]) => (
                <th key={title}>{title}</th>
              ))}
              {category !== "device_offline" && <th>状态</th>}
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {(data?.items ?? []).map((row, index) => (
              <tr key={row.id}>
                {cols.map(([title, cell], i) => (
                  <td key={title} title={i === 0 ? `ALERT-${row.id}` : undefined}>
                    {cell(row, (page - 1) * pageSize + index + 1)}
                  </td>
                ))}
                {category !== "device_offline" && <td className="nowrap">
                  <em className={row.recovered_at ? "green" : "red"}>
                    {row.recovered_at ? "已恢复" : "持续异常"}
                  </em>
                  {row.acknowledged_at && <small className="muted"> · 已人工确认</small>}
                </td>}
                <td className="nowrap">
                  <div className="row-links">
                    <RowLink onClick={() => setDetailId(row.id)}>
                      详情
                    </RowLink>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!busy && !error && !data?.items.length && <p className="empty">当前条件下没有告警记录</p>}
      </div>
      <Pager
        page={page}
        pageSize={pageSize}
        total={data?.total ?? 0}
        busy={busy}
        onPage={setPage}
        prevLabel="告警上一页"
        nextLabel="告警下一页"
        onPageSize={(size) => {
          setPageSize(size);
          setPage(1);
        }}
      />
      </div>
    </section>
    </>
  );
}
