"use client";
import { trimDecimal } from "../lib/decimal-text";
import { useEffect, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability } from "./permissions";
import { usePageRefresh } from "./page-refresh";
import { Pager, TableToolbar } from "./list-kit";
type Report = ApiSchemas["ChargingReport"];
type Subsidy = ApiSchemas["SubsidyStream"];
type Order = ApiSchemas["OrderStream"];
const orderLabel = (order: Order) => `${order.source}${order.is_demo ? " · 演示" : ""}`;
const subsidyLabel = (item: Subsidy) => (item.is_demo ? "演示核算" : "登记核算");
const orderColumns = [
  ["充电量（度）", (order: Order) => trimDecimal(order.kwh.value)],
  ["充电次数（次）", (order: Order) => String(order.completed_orders)],
  ["充电时长（小时）", (order: Order) => trimDecimal(order.duration_hours)],
] as const;
const subsidyColumns = [
  ["汇算补贴", (item: Subsidy) => item.base_amount],
  ["实际补贴", (item: Subsidy) => item.adjusted_amount],
] as const;
/** One stream shows a plain value; several keep their source identity (decision 2026-11). */
function Streams<T>({
  items,
  value,
  label,
  missing,
}: {
  items: readonly T[];
  value: (item: T) => string | null | undefined;
  label: (item: T) => string;
  missing: string;
}) {
  if (!items.length) return <>—</>;
  if (items.length === 1) return <>{value(items[0]) ?? missing}</>;
  return (
    <>
      {items.map((item) => (
        <div className="report-metric-value" key={label(item)}>
          {value(item) ?? missing}
          <small>{label(item)}</small>
        </div>
      ))}
    </>
  );
}
const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
function initialFilters(): {
  period: Report["period"];
  period_date: string;
  period_end_date: string;
  dimension: Report["dimension"];
  q: string;
} {
  return {
    period: "month",
    period_date: today(),
    period_end_date: "",
    dimension: "station",
    q: "",
  };
}
export function ChargingSubsidyReport() {
  const statistics = useCapability("statistics.read"),
    orders = useCapability("orders.read"),
    subsidies = useCapability("subsidy.read");
  const exportStats = useCapability("statistics.export"),
    exportOrders = useCapability("orders.export");
  const allowed = statistics && orders && subsidies;
  const [draft, setDraft] = useState(() => initialFilters());
  // Prototype rm7ZdpzM5Z opens on the current month.
  const [query, setQuery] = useState<
    (typeof draft & { page: number; refresh: number }) | null
  >(() => ({ ...initialFilters(), page: 1, refresh: 0 }));
  const [data, setData] = useState<Report | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [exporting, setExporting] = useState(false);
  const revision = usePageRefresh();
  useEffect(() => {
    if (!allowed || !query) return;
    const controller = new AbortController();
    setBusy(true);
    setError("");
    typedApi
      .GET("/api/v1/statistics/charging-subsidy", {
        params: {
          query: {
            period: query.period,
            period_date: query.period_date,
            period_end_date: query.period_end_date || undefined,
            dimension: query.dimension,
            q: query.q,
            page: query.page,
            page_size: 20,
          },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "综合报表读取失败"));
        const last = Math.max(1, Math.ceil(data.total / data.page_size));
        if (query.page > last)
          setQuery((current) =>
            current ? { ...current, page: last } : current,
          );
        else setData(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "综合报表读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [allowed, query, revision]);
  async function download() {
    if (!data || exporting) return;
    setExporting(true);
    setError("");
    try {
      const result = await typedApi.GET(
        "/api/v1/statistics/charging-subsidy/export",
        {
          params: {
            query: {
              period: data.period,
              period_date: data.period_date,
              period_end_date: data.end_date,
              dimension: data.dimension,
              q: data.q,
            },
          },
          parseAs: "blob",
        },
      );
      if (!result.data)
        throw new Error(apiError(result.error, "综合报表导出失败"));
      if (
        result.response.headers.get("content-type") !==
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      )
        throw new Error("导出格式不正确，请重试");
      const url = URL.createObjectURL(result.data),
        link = document.createElement("a");
      const encoded = result.response.headers
        .get("content-disposition")
        ?.match(/filename\*=UTF-8''([^;]+)/)?.[1];
      link.download = encoded
        ? decodeURIComponent(encoded)
        : "ronghub-charging-subsidy.xlsx";
      link.href = url;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "综合报表导出失败");
    } finally {
      setExporting(false);
    }
  }
  if (!allowed) return null;
  const hasDemo =
    !!data &&
    (data.orders.some((stream) => stream.is_demo) ||
      data.subsidies.some((stream) => stream.is_demo));
  return (
    <section className="panel record-list combined-report" aria-label="充电与补贴综合报表">
      <form
        className="query-bar"
        aria-label="统计条件"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery({ ...draft, page: 1, refresh: (query?.refresh ?? 0) + 1 });
        }}
      >
        <div className="query-fields">
          <div className="query-range combined-period">
            <span className="query-range-label">统计时间</span>
            <select
              aria-label="综合统计周期"
              value={draft.period}
              onChange={(e) => {
                if (
                  e.target.value === "day" ||
                  e.target.value === "month" ||
                  e.target.value === "year"
                )
                  setDraft({ ...draft, period: e.target.value });
              }}
            >
              <option value="day">日</option>
              <option value="month">月</option>
              <option value="year">年</option>
            </select>
            <input
              type="date"
              aria-label="综合周期日期"
              value={draft.period_date}
              min="1900-01-01"
              max="9998-12-31"
              required
              onChange={(e) => setDraft({ ...draft, period_date: e.target.value })}
            />
            <em>至</em>
            <input
              type="date"
              aria-label="综合周期结束日期"
              min={draft.period_date || "1900-01-01"}
              max="9998-12-31"
              value={draft.period_end_date}
              onChange={(e) => setDraft({ ...draft, period_end_date: e.target.value })}
            />
          </div>
          <label>
            场站名称
            <input
              aria-label="综合场站名称"
              placeholder="支持输入搜索"
              value={draft.q}
              maxLength={150}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
            />
          </label>
        </div>
        <div className="query-actions">
          <button className="primary" aria-label="查询综合报表" disabled={busy}>
            查询
          </button>
          <button
            className="outline"
            type="button"
            aria-label="重置统计条件"
            disabled={busy || exporting}
            onClick={() => {
              const initial = initialFilters();
              setDraft(initial);
              setQuery({ ...initial, page: 1, refresh: (query?.refresh ?? 0) + 1 });
              setError("");
            }}
          >
            重置
          </button>
        </div>
      </form>
      {error && (
        <p className="error application-list-note" role="alert">
          {error}
        </p>
      )}
      {busy && !data && (
        <p className="empty" role="status">
          正在生成统计…
        </p>
      )}
      {data && (
        <>
          <section className="combined-kpis" aria-label="综合全查询汇总">
            <article className="combined-kpi-card">
              <h3>充电业务</h3>
              <div>
                {orderColumns.map(([label, value]) => (
                  <div className="combined-kpi" key={label} aria-label={label}>
                    <strong>
                      <Streams
                        items={data.orders}
                        value={value}
                        label={orderLabel}
                        missing="暂无数据"
                      />
                    </strong>
                    <span>{label}</span>
                  </div>
                ))}
              </div>
            </article>
            <article className="combined-kpi-card">
              <h3>运营补贴</h3>
              <div>
                {subsidyColumns.map(([label, value]) => (
                  <div className="combined-kpi" key={label} aria-label={`${label}（元）`}>
                    <strong>
                      <Streams
                        items={data.subsidies}
                        value={value}
                        label={subsidyLabel}
                        missing="未分摊"
                      />
                    </strong>
                    <span>{label}（元）</span>
                  </div>
                ))}
              </div>
            </article>
          </section>
          <div className="combined-dimensions tab-strip" role="group" aria-label="综合汇总维度">
            {(
              [
                ["station", "场站汇总"],
                ["equipment", "电桩汇总"],
              ] as const
            ).map(([dimension, label]) => (
              <button
                key={dimension}
                type="button"
                className={draft.dimension === dimension ? "active" : undefined}
                aria-pressed={draft.dimension === dimension}
                onClick={() => {
                  setDraft((current) => ({ ...current, dimension }));
                  setQuery((current) =>
                    current && current.dimension !== dimension
                      ? { ...current, dimension, page: 1 }
                      : current,
                  );
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <TableToolbar>
            {exportStats && exportOrders && (
              <button
                type="button"
                className="outline"
                aria-label="导出综合报表 Excel"
                disabled={busy || exporting}
                onClick={download}
              >
                {exporting ? "正在导出…" : "导出"}
              </button>
            )}
            <span className="table-toolbar-note">
              {data.start_date} 至 {data.end_date}（北京） ·{" "}
              {data.dimension === "station" ? "场站汇总" : "电桩汇总"}
              {hasDemo ? " · 含演示数据" : ""}
            </span>
          </TableToolbar>
          {data.items.length ? (
            <div
              className="table-wrap"
              tabIndex={0}
              role="region"
              aria-label="综合报表明细，可横向滚动"
            >
              <table className="aligned-records combined-table">
                <thead>
                  <tr>
                    {data.dimension === "equipment" && (
                      <>
                        <th rowSpan={2} scope="col">
                          电桩名称
                        </th>
                        <th rowSpan={2} scope="col">
                          电桩编码
                        </th>
                      </>
                    )}
                    <th rowSpan={2} scope="col">
                      场站名称
                    </th>
                    <th colSpan={orderColumns.length} scope="colgroup">
                      充电业务
                    </th>
                    <th colSpan={subsidyColumns.length} scope="colgroup">
                      运营补贴（元）
                    </th>
                  </tr>
                  <tr>
                    {[...orderColumns, ...subsidyColumns].map(([label]) => (
                      <th key={label} scope="col">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((row) => (
                    <tr key={row.key}>
                      {data.dimension === "equipment" && (
                        <>
                          <td>
                            {row.kind === "equipment"
                              ? row.equipment_name
                              : "未匹配台账的源桩"}
                            {row.reference_source && <small>来源：{row.reference_source}</small>}
                          </td>
                          <td>{row.equipment_external_id ?? "来源未提供编码"}</td>
                        </>
                      )}
                      <td>{row.station_name}</td>
                      {orderColumns.map(([label, value]) => (
                        <td key={label} className="numeric-cell">
                          <Streams
                            items={row.orders}
                            value={value}
                            label={orderLabel}
                            missing="未上报"
                          />
                        </td>
                      ))}
                      {subsidyColumns.map(([label, value]) => (
                        <td key={label} className="numeric-cell">
                          <Streams
                            items={row.subsidies}
                            value={value}
                            label={subsidyLabel}
                            missing="未分摊"
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="empty">当前条件下没有汇总对象</p>
          )}
          <Pager
            page={data.page}
            pageSize={data.page_size}
            total={data.total}
            busy={busy}
            onPage={(page) =>
              setQuery((current) => (current ? { ...current, page } : current))
            }
            prevLabel="综合上一页"
            nextLabel="综合下一页"
          />
          <details className="quality-method combined-method">
            <summary>统计口径</summary>
            <p>{data.notice}</p>
            <p>
              当前授权 {data.selected_station_count} 站、台账设备 {data.current_equipment_count} 台；跨周期未计入{" "}
              {data.cross_period_claim_count} 份申请，未提供设备分摊的旧申请{" "}
              {data.legacy_claim_count} 份。电桩汇总的实际补贴仅在有设备分摊时显示。
            </p>
            {data.orders.map((stream) => (
              <p key={orderLabel(stream)}>
                {orderLabel(stream)}：已完成 {stream.completed_orders} / 观测 {stream.observed_orders} 单；完成订单缺失 电量{" "}
                {stream.kwh.missing_orders} / 时长 {stream.duration_seconds.missing_orders}
              </p>
            ))}
            {!data.orders.length && <p>暂无来源订单，不能推断充电量为零。</p>}
          </details>
        </>
      )}
    </section>
  );
}
