"use client";

import { useEffect, useState } from "react";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";
import { inventoryResult, pullMode, queryStart } from "../lib/station-pull";
import { Pager, QueryBar, RowLink, TableToolbar } from "./list-kit";
import { usePageRefresh } from "./page-refresh";
import { useCapability } from "./permissions";
import { isSyncRunning, useCanSyncStations } from "./station-sync-action";
import { StatusTag } from "./ui/status-tag";
import { pushTime } from "./charging-push-panel";
import { PullPackets } from "./charging-pull-log";

type Pull = ApiSchemas["PullRecord"];
type Method = ApiSchemas["PullCall"]["method"];
const methods = { query_token: "获取令牌", query_stations_info: "查询场站信息" };
const states = {
  pending: "等待执行", running: "执行中", retry: "等待重试",
  succeeded: "成功", failed: "失败",
};
const triggers: Record<string, string> = {
  activation: "自动启用", verification: "配置校验", callback: "推送补拉",
  operator: "运营商手动", regulator: "监管端手动",
};
const defaults = { start: "", end: "", method: "" as Method | "", status: "" as Pull["status"] | "" };
const nextDate = (day: string) => new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
const trigger = (item: Pull) => triggers[item.trigger ?? ""] ?? "未记录";
const elapsed = (item: Pull) => item.duration_ms == null ? "—" : item.duration_ms + " ms";

function PullStatus({ status }: { status: Pull["status"] }) {
  return (
    <StatusTag tone={status === "succeeded" ? "success" : status === "failed" ? "danger" : "warning"}>
      {states[status]}
    </StatusTag>
  );
}

function counts(item: Pull) {
  const { stations, excluded, invalid } = item.result;
  if (stations == null) return item.error || "—";
  if (item.purpose === "inventory") return inventoryResult(item);
  return [
    "校验 " + stations + " 站",
    !!excluded && "范围外 " + excluded, !!invalid && "无效 " + invalid,
  ].filter(Boolean).join(" · ");
}

export function ChargingPullRecords({ onBack }: { onBack: () => void }) {
  const allowed = useCanSyncStations();
  const [draft, setDraft] = useState(defaults);
  const [query, setQuery] = useState(defaults);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [selected, setSelected] = useState<number>();
  const [result, setResult] = useState<ApiSchemas["PullRecordPage"]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const revision = usePageRefresh();

  useEffect(() => {
    if (!allowed || selected != null) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const { data, error } = await typedApi.GET("/api/v1/charging-interfaces/me/records", {
          cache: "no-store", signal: controller.signal,
          params: { query: {
            method: query.method || undefined, status: query.status || undefined,
            from_at: query.start ? query.start + "T00:00:00+08:00" : undefined,
            to_at: query.end ? nextDate(query.end) + "T00:00:00+08:00" : undefined,
            page, page_size: size,
          } },
        });
        if (controller.signal.aborted) return;
        if (!data) throw Error(apiError(error, "读取拉取记录失败"));
        setResult(data);
        if (data.items.some((item) => isSyncRunning(item.status))) timer = setTimeout(load, 3000);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "读取失败");
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }
    setBusy(true);
    setError("");
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [allowed, selected, revision, refresh, page, query, size]);

  if (!allowed) return <p className="empty">当前账号无权查看全企业拉取记录。</p>;
  return (
    <section className="panel record-list charging-push-records pull-records" aria-label="拉取记录">
      <div className="panel-title">
        <h2>{selected ? "拉取记录 #" + selected : "拉取记录"}</h2>
        <div className="action-row">
          <button className="outline" onClick={selected ? () => setSelected(undefined) : onBack}>
            {selected ? "返回拉取记录" : "返回拉取配置"}
          </button>
          <button className="outline" disabled={!selected && busy} onClick={() => setRefresh((v) => v + 1)}>刷新</button>
        </div>
      </div>
      {selected ? (
        <Detail id={selected} key={selected} method={query.method} revision={revision + "-" + refresh} />
      ) : (
        <>
          <QueryBar collapsible={false} busy={busy} searchLabel="查询拉取记录"
            onSearch={() => { setPage(1); setQuery({ ...draft }); }}
            onReset={() => { setPage(1); setDraft(defaults); setQuery({ ...defaults }); }}>
            <label>接口名称<select value={draft.method} onChange={(e) => setDraft({ ...draft, method: e.target.value as Method | "" })}>
              <option value="">全部</option>
              {Object.entries(methods).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select></label>
            <label>执行状态<select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as Pull["status"] | "" })}>
              <option value="">全部</option>
              {Object.entries(states).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select></label>
            <label>拉取开始日期<input type="date" max={draft.end || undefined} value={draft.start}
              onChange={(e) => setDraft({ ...draft, start: e.target.value })} /></label>
            <label>拉取结束日期<input type="date" min={draft.start || undefined} value={draft.end}
              onChange={(e) => setDraft({ ...draft, end: e.target.value })} /></label>
          </QueryBar>
          {error && <p role="alert" className="error">{error}</p>}
          <TableToolbar>
            <span className="muted">按任务汇总 · 北京时间 · 耗时为各次请求之和</span>
            <span className="table-toolbar-note">正常报文保留 7 天，异常报文保留 30 天</span>
          </TableToolbar>
          <div className="table-wrap" role="region" aria-label="拉取记录列表" tabIndex={0}>
            <table>
              <thead><tr>{["编号", "拉取时间", "任务 / 接口", "同步模式 / 查询起始时间", "响应 / 总耗时", "执行状态", "处理结果", "操作"].map((label) => <th key={label}>{label}</th>)}</tr></thead>
              <tbody>{result?.items.map((item) => (
                <tr key={item.id}>
                  <td><RowLink label={"查看拉取记录 #" + item.id} onClick={() => setSelected(item.id)}>#{item.id}</RowLink></td>
                  <td className="cell-meta">{pushTime(item.created_at)}</td>
                  <td>{item.purpose === "verify" ? "接口校验" : "同步电站"} · {trigger(item)}
                    <div className="cell-meta">{item.methods.map((m) => methods[m]).join("、")}</div>
                  </td>
                  <td>
                    {item.status === "pending" && !item.pull_mode ? "待执行" : pullMode(item)}
                    {item.pull_mode && <div className="cell-meta">{queryStart(item)}</div>}
                  </td>
                  <td>
                    {item.last_http_status ? "HTTP " + item.last_http_status : "—"}
                    <div className="cell-meta">{elapsed(item)}</div>
                  </td>
                  <td><PullStatus status={item.status} /></td>
                  <td className="pull-result">
                    {counts(item)}
                    {item.ledger_stations != null && <div className="cell-meta">台账共 {item.ledger_stations} 座场站</div>}
                  </td>
                  <td><RowLink label={"详情 #" + item.id} onClick={() => setSelected(item.id)}>详情</RowLink></td>
                </tr>
              ))}</tbody>
            </table>
            {busy && !result && <p role="status" className="empty">正在读取拉取记录…</p>}
            {!busy && result && !result.items.length && <p className="empty">暂无符合条件的拉取记录</p>}
          </div>
          <Pager page={page} pageSize={size} total={result?.total ?? 0} busy={busy}
            onPage={setPage} onPageSize={(n) => { setSize(n); setPage(1); }} />
        </>
      )}
    </section>
  );
}

function Detail({ id, revision, method }: { id: number; revision: string; method: Method | "" }) {
  const [item, setItem] = useState<ApiSchemas["PullRecordDetail"]>();
  const [error, setError] = useState("");
  const canView = useCapability("applications.submit");
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const { data, error } = await typedApi.GET("/api/v1/charging-interfaces/me/records/{task_id}", {
          params: { path: { task_id: id } }, signal: controller.signal, cache: "no-store",
        });
        if (controller.signal.aborted) return;
        if (!data) throw Error(apiError(error, "读取拉取详情失败"));
        setItem(data);
        if (isSyncRunning(data.status)) timer = setTimeout(load, 3000);
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "读取失败");
      }
    }
    setError("");
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [id, revision]);
  if (error) return <p role="alert" className="error">{error}</p>;
  if (!item) return <p role="status" className="empty">正在读取拉取详情…</p>;
  const verify = item.purpose === "verify";
  return (
    <>
      <div className="sync-request-receipt sync-interface push-channel-facts">
        <dl>
          <div><dt>执行状态</dt><dd><PullStatus status={item.status} /> {trigger(item)}</dd></div>
          <div><dt>拉取时间（北京）</dt><dd>{pushTime(item.created_at)}</dd></div>
          <div><dt>完成时间（北京）</dt><dd>{pushTime(item.completed_at)}</dd></div>
          <div><dt>同步模式</dt><dd>{item.status === "pending" && !item.pull_mode ? "待执行" : pullMode(item)}</dd></div>
          <div><dt>查询起始时间（北京）</dt><dd>{item.status === "pending" && !item.pull_mode ? "待执行" : queryStart(item)}</dd></div>
          <div><dt>同步后场站总数</dt><dd>{verify ? "仅校验，不入库" : item.ledger_stations == null ? "—" : item.ledger_stations + " 座场站"}</dd></div>
          <div><dt>执行次数 / 已记录请求</dt><dd>{item.attempts} 次 / {item.calls.length} 次</dd></div>
          <div><dt>请求总耗时</dt><dd>{elapsed(item)}</dd></div>
          <div><dt>{verify ? "校验结果（不入库）" : "入库结果"}</dt>
            <dd>{item.error ? (verify ? "未通过" : "未入库") : counts(item)}</dd>
            {item.result.stations > 0 && item.result.equipment != null && <small>{item.result.equipment} 台设备 · {item.result.connectors} 个充电接口</small>}
          </div>
        </dl>
        {item.error && <p className="receipt-log-reason">{item.error}</p>}
      </div>
      {item.calls.length ? (
        <PullPackets item={item} canView={canView} method={method} revision={revision} />
      ) : (
        <p className="empty">
          {isSyncRunning(item.status) ? "等待本次请求完成…" : "没有可查看的请求明细。历史任务未留存报文或报文已过期。"}
        </p>
      )}
    </>
  );
}
