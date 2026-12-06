"use client";
import { useEffect, useRef, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability } from "./permissions";
import { usePageRefresh } from "./page-refresh";
import { SubsidyLedgerDetail } from "./subsidy-ledger-detail";
import { useRecordFocus } from "./use-record-focus";
import { Pager, RowLink } from "./list-kit";
const initial = { q: "", status: "", paid_from: "", paid_to: "", page: 1 };
const time = (value: string | null | undefined) =>
  value
    ? new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "未留存";
export function SubsidyLedger({
  onOpen,
  busy,
}: {
  onOpen: (id: number) => void;
  busy: boolean;
}) {
  const [selected, setSelected] = useState<ApiSchemas["LedgerItem"] | null>(
    null,
  );
  const workspaceRef = useRecordFocus(selected?.id);
  const [draft, setDraft] = useState(initial),
    [query, setQuery] = useState(initial),
    [data, setData] = useState<ApiSchemas["LedgerPage"] | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [exporting, setExporting] = useState(false);
  const sequence = useRef(0),
    revision = usePageRefresh(),
    canExport = useCapability("subsidy.export");
  function params(): {
    q: string;
    status: "" | "approved" | "disbursed";
    paid_from: string | undefined;
    paid_to: string | undefined;
    page: number;
  } {
    const status = query.status;
    if (status !== "" && status !== "approved" && status !== "disbursed")
      throw Error("不支持的状态");
    return {
      ...query,
      status,
      paid_from: query.paid_from || undefined,
      paid_to: query.paid_to || undefined,
    };
  }
  useEffect(() => {
    const current = ++sequence.current,
      controller = new AbortController();
    setLoading(true);
    setError("");
    setData(null);
    typedApi
      .GET("/api/v1/subsidy/ledger", {
        params: { query: { ...params(), page_size: 20 } },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (!data) throw Error(apiError(error, "补贴记录读取失败"));
        if (sequence.current === current) {
          const last = Math.max(1, Math.ceil(data.total / 20));
          if (query.page > last) setQuery({ ...query, page: last });
          else setData(data);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted && sequence.current === current)
          setError(e instanceof Error ? e.message : "读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted && sequence.current === current)
          setLoading(false);
      });
    return () => controller.abort();
  }, [query, revision]);
  async function download() {
    setExporting(true);
    setError("");
    try {
      const { data, error } = await typedApi.GET(
        "/api/v1/subsidy/ledger/export",
        { params: { query: params() }, parseAs: "blob", cache: "no-store" },
      );
      if (!data) throw Error(apiError(error, "补贴记录导出失败"));
      const url = URL.createObjectURL(data),
        a = document.createElement("a");
      a.href = url;
      a.download = "ronghub-subsidy-ledger.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "导出失败");
    } finally {
      setExporting(false);
    }
  }
  const offset = (query.page - 1) * 20;
  return (
    <section ref={workspaceRef}>
      <section
        className="panel subsidy-ledger record-pane"
        hidden={!!selected}
        aria-label="补贴生成与发放记录"
      >
        <div className="panel-title">
          <h2>补贴记录查询与导出</h2>
        </div>
        <form
          className="ledger-query"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery({ ...draft, page: 1 });
          }}
        >
          <label>
            运营商
            <input
              aria-label="补贴台账名称"
              placeholder="请输入运营商或场站"
              value={draft.q}
              maxLength={150}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
            />
          </label>
          <div className="ledger-range">
            <span>发放补贴时间</span>
            <input
              aria-label="台账发放登记开始日"
              type="date"
              max="9999-12-30"
              value={draft.paid_from}
              onChange={(e) => setDraft({ ...draft, paid_from: e.target.value })}
            />
            <span className="muted">至</span>
            <input
              aria-label="台账发放登记结束日"
              type="date"
              max="9999-12-30"
              value={draft.paid_to}
              onChange={(e) => setDraft({ ...draft, paid_to: e.target.value })}
            />
          </div>
          <label>
            状态
            <select
              aria-label="补贴台账状态"
              value={draft.status}
              onChange={(e) => setDraft({ ...draft, status: e.target.value })}
            >
              <option value="">全部</option>
              <option value="approved">待发放</option>
              <option value="disbursed">已发放</option>
            </select>
          </label>
          <div className="action-row">
            <button className="primary" aria-label="查询补贴台账" disabled={loading || busy}>
              查询
            </button>
            <button
              type="button"
              className="outline"
              aria-label="重置台账筛选"
              disabled={loading || busy}
              onClick={() => {
                setDraft(initial);
                setQuery({ ...initial });
              }}
            >
              重置
            </button>
          </div>
        </form>
        <div className="ledger-toolbar">
          {canExport && (
            <button
              type="button"
              className="primary"
              aria-label="导出补贴记录"
              disabled={loading || busy || exporting}
              onClick={() => void download()}
            >
              {exporting ? "正在导出…" : "导出"}
            </button>
          )}
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {loading && !data && (
          <p className="empty" role="status">
            正在读取补贴记录…
          </p>
        )}
        <div className="table-wrap">
          <table className="aligned-records fit-table ledger-table">
            <thead>
              <tr>
                {[
                  "序号",
                  "补贴生成时间",
                  "补贴周期",
                  "运营商",
                  "汇算补贴金额（元）",
                  "实际补贴金额（元）",
                  "发放确认时间",
                  "状态",
                  "操作",
                ].map((s) => (
                  <th key={s} className={s.endsWith("（元）") ? "numeric-cell" : undefined}>
                    {s}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data?.items.map((row, index) => (
                <tr key={row.id}>
                  <td>{offset + index + 1}</td>
                  <td>{time(row.approved_at)}</td>
                  <td>
                    {row.start_date} ~ {row.end_date}
                  </td>
                  <td>
                    {row.operator_name}
                    <small>
                      {row.station_name} · SUB-{row.id}
                    </small>
                  </td>
                  <td className="numeric-cell">{row.base_amount}</td>
                  <td className="numeric-cell">{row.adjusted_amount}</td>
                  <td>{row.recorded_disbursement_at ? time(row.recorded_disbursement_at) : "-"}</td>
                  <td>
                    <em className={row.status === "disbursed" ? "green" : "amber"}>
                      {row.status === "disbursed" ? "已发放" : "待发放"}
                    </em>
                  </td>
                  <td>
                    <div className="row-links">
                      <RowLink disabled={busy || loading} onClick={() => setSelected(row)}>
                        补贴明细
                      </RowLink>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data?.total === 0 && !loading && (
          <p className="empty">当前条件下没有已核定补贴记录</p>
        )}
        <Pager
          page={query.page}
          pageSize={20}
          total={data?.total ?? 0}
          busy={busy || loading}
          onPage={(page) => setQuery({ ...query, page })}
          prevLabel="台账上一页"
          nextLabel="台账下一页"
        />
        <details className="ledger-notice">
          <summary>时间及金额口径</summary>
          <p>
            本页只展示审核通过（待发放）及已确认发放的补贴记录。补贴记录在审核通过时生成，补贴生成时间即审核通过时间；实际补贴金额为审核确定的金额。发放确认时间是监管确认发放的登记时间，资金实际到账时间未留存，不以此代替。日期筛选使用北京时间的发放确认日，导出使用已应用条件。
          </p>
        </details>
      </section>
      {selected && (
        <SubsidyLedgerDetail
          key={selected.id}
          record={
            data?.items.find((item) => item.id === selected.id) ?? selected
          }
          busy={busy}
          onBack={() => setSelected(null)}
          onOpenApplication={() => onOpen(selected.id)}
        />
      )}
    </section>
  );
}
