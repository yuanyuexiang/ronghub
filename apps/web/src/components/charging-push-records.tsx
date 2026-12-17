"use client";

import { useEffect, useState } from "react";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";
import { ReceiptTabs } from "./charging-push-log";
import { pushMethods, pushTime } from "./charging-push-panel";
import { Pager, QueryBar, RowLink, TableToolbar } from "./list-kit";
import { usePageRefresh } from "./page-refresh";
import { useCapability } from "./permissions";

const statusLabels = {
  queued: "已接收 · 待处理", verified: "联调通过", applied: "已入库", rejected: "已拒绝", failed: "处理失败",
};
type Record = ApiSchemas["ReceiptSummary"];
const defaults = { operator: "", method: "" as keyof typeof pushMethods | "", status: "" as Record["status"] | "", start: "", end: "" };
const nextDate = (day: string) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);

export function ChargingPushRecords({ review, csrf, initialOperator, onBack }: {
  review: boolean; csrf: string; initialOperator?: number; onBack: () => void;
}) {
  const initial = { ...defaults, operator: initialOperator ? String(initialOperator) : "" };
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [result, setResult] = useState<ApiSchemas["ReceiptPage"]>();
  const [channels, setChannels] = useState<ApiSchemas["PushChannel"][]>([]);
  const [selected, setSelected] = useState<Record | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const revision = usePageRefresh();
  const canViewLog = useCapability(review ? "sync.write" : "applications.submit");
  const canRetry = canViewLog && review;
  useEffect(() => {
    if (!review) return;
    const controller = new AbortController();
    typedApi.GET("/api/v1/charging-push/channels", { signal: controller.signal })
      .then(({ data }) => { if (data && !controller.signal.aborted) setChannels(data.items); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [review]);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    typedApi.GET("/api/v1/charging-push/receipts", {
      signal: controller.signal,
      params: { query: {
        operator_id: query.operator ? Number(query.operator) : undefined,
        method: query.method || undefined, status: query.status || undefined,
        from_at: query.start ? `${query.start}T00:00:00+08:00` : undefined,
        to_at: query.end ? `${nextDate(query.end)}T00:00:00+08:00` : undefined,
        page, page_size: size,
      } },
    }).then(({ data, error }) => {
      if (controller.signal.aborted) return;
      if (!data) throw Error(apiError(error, "读取推送记录失败"));
      setResult(data);
      setSelected((selected) => data.items.find((item) => item.id === selected?.id) ?? selected);
    }).catch((error) => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [page, query, refresh, revision, size]);
  async function retry() {
    if (!selected || busy) return;
    setBusy(true);
    setError("");
    try {
      const { data, error } = await typedApi.POST("/api/v1/charging-push/receipts/{receipt_id}/retry", {
        headers: { "x-csrf-token": csrf }, params: { path: { receipt_id: selected.id } },
      });
      if (!data) throw Error(apiError(error, "重试处理失败"));
      setSelected(data);
      setRefresh((value) => value + 1);
    } catch (error) { setError(error instanceof Error ? error.message : "重试处理失败"); }
    finally { setBusy(false); }
  }
  return (
    <section className="panel record-list charging-push-records" aria-label="推送记录">
      <div className="panel-title">
        <h2>{selected ? `推送记录 #${selected.id}` : "推送记录"}</h2>
        <div className="action-row">
          <button className="outline" disabled={busy} onClick={selected ? () => setSelected(null) : onBack}>{selected ? "返回推送记录" : review ? "返回同步任务" : "返回推送配置"}</button>
          <button className="outline" disabled={busy} onClick={() => setRefresh((value) => value + 1)}>刷新</button>
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {selected ? (
        <ReceiptTabs key={selected.id} enabled={canViewLog} receipt={selected} revision={`${revision}-${refresh}`}>
          <div className="sync-request-receipt sync-interface push-channel-facts">
            <dl>
              <div><dt>运营商</dt><dd>{selected.operator_name}</dd></div>
              <div><dt>接口</dt><dd>{pushMethods[selected.method]}</dd></div>
              <div><dt>环境</dt><dd>{selected.is_test ? "联调" : "正式"}</dd></div>
              <div><dt>台账来源</dt><dd>{selected.source}</dd></div>
              <div><dt>报文时间</dt><dd>{pushTime(selected.source_at)}</dd></div>
              <div><dt>接收时间</dt><dd>{pushTime(selected.received_at)}</dd></div>
              <div><dt>协议回执</dt><dd>{selected.accepted === false ? "Status 1 · 忽略" : "Status 0 · 接受"}</dd></div>
              <div><dt>处理状态</dt><dd>{statusLabels[selected.status]}</dd></div>
              <div><dt>处理时间</dt><dd>{pushTime(selected.processed_at)}</dd></div>
              <div><dt>尝试次数</dt><dd>{selected.attempts}</dd></div>
              {selected.references.length > 0 && <div><dt>业务编号</dt><dd>{selected.references.join("、")}</dd></div>}
              {selected.changed != null && !selected.is_test && <div><dt>写入或更新</dt><dd>{selected.changed} 条</dd></div>}
            </dl>
            {selected.error && <p className="muted">{selected.error}</p>}
            {selected.retryable && canRetry && <button className="outline" disabled={busy} onClick={() => void retry()}>重试处理</button>}
          </div>
        </ReceiptTabs>
      ) : (
        <>
          <dl className="push-record-totals">
            <div><dt>今日接收</dt><dd>{result?.today_received ?? "—"}</dd></div>
            <div><dt>待处理</dt><dd>{result?.pending ?? "—"}</dd></div>
            <div><dt>今日拒绝或失败</dt><dd>{result?.today_failed ?? "—"}</dd></div>
          </dl>
          <QueryBar collapsible={false} busy={busy} searchLabel="查询推送记录"
            onSearch={() => { setPage(1); setQuery({ ...draft }); }}
            onReset={() => { setDraft(defaults); setPage(1); setQuery(defaults); }}>
            {review && <label>运营商<select value={draft.operator} onChange={(e) => setDraft({ ...draft, operator: e.target.value })}>
              <option value="">全部</option>{channels.map((c) => <option key={c.operator_id} value={c.operator_id}>{c.operator_name}</option>)}
            </select></label>}
            <label>推送类型<select value={draft.method} onChange={(e) => setDraft({ ...draft, method: e.target.value as keyof typeof pushMethods | "" })}>
              <option value="">全部</option>{Object.entries(pushMethods).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select></label>
            <label>处理状态<select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as Record["status"] | "" })}>
              <option value="">全部</option>{Object.entries(statusLabels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select></label>
            <label>接收开始日期<input type="date" value={draft.start} max={draft.end || undefined} onChange={(e) => setDraft({ ...draft, start: e.target.value })} /></label>
            <label>接收结束日期<input type="date" value={draft.end} min={draft.start || undefined} onChange={(e) => setDraft({ ...draft, end: e.target.value })} /></label>
          </QueryBar>
          <TableToolbar><span className="muted">时间按北京时间显示</span></TableToolbar>
          <div className="table-wrap" role="region" aria-label="推送记录列表" tabIndex={0}>
            <table>
              <thead><tr>{["编号", "接收时间", "运营商", "类型", "环境", "处理状态", "异常"].map((label) => <th key={label}>{label}</th>)}</tr></thead>
              <tbody>{result?.items.map((item) => (
                <tr key={item.id}><td><RowLink label={`查看推送记录 #${item.id}`} onClick={() => setSelected(item)}>#{item.id}</RowLink></td>
                  <td className="cell-meta">{pushTime(item.received_at)}</td><td>{item.operator_name}</td>
                  <td>{pushMethods[item.method]}</td><td>{item.is_test ? "联调" : "正式"}</td><td>{statusLabels[item.status]}</td>
                  <td>{item.error || "—"}</td></tr>
              ))}</tbody>
            </table>
            {result && !result.items.length && <p className="empty">暂无符合条件的推送记录</p>}
          </div>
          <Pager page={page} pageSize={size} total={result?.total ?? 0} busy={busy} onPage={setPage} onPageSize={(size) => { setSize(size); setPage(1); }} />
        </>
      )}
    </section>
  );
}
