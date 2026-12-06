"use client";
import { useEffect, useRef, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
import { PageSizeAndJump } from "./page-size-and-jump";
import { Pager, QueryBar, TableToolbar } from "./list-kit";
import { useCapability } from "./permissions";
function useRead<T>(
  query: object,
  read: (signal: AbortSignal) => Promise<{ data?: T; error?: unknown }>,
) {
  const loader = useRef(read);
  loader.current = read;
  const revision = usePageRefresh();
  const [data, setData] = useState<T | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    const c = new AbortController();
    setLoading(true);
    setError("");
    setData(null);
    loader
      .current(c.signal)
      .then((r) => {
        if (!r.data) throw Error(apiError(r.error, "读取失败"));
        if (!c.signal.aborted) setData(r.data);
      })
      .catch((e) => {
        if (!c.signal.aborted)
          setError(e instanceof Error ? e.message : "读取失败");
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [query, revision]);
  return { data, error, loading };
}
const stamp = (value: string) =>
  new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
function Pages({
  page,
  total,
  onChange,
  disabled,
  pageSize = 20,
  onPageSizeChange,
}: {
  page: number;
  total: number;
  onChange: (page: number) => void;
  disabled: boolean;
  pageSize?: number;
  onPageSizeChange?: (pageSize: number) => void;
}) {
  return (
    <div className="publication-pagination">
      <button
        className="outline pager-step-text"
        disabled={disabled || page <= 1}
        onClick={() => onChange(page - 1)}
      >
        上一页
      </button>
      <span>
        第{page}页 · 共{total}条
      </span>
      <button
        className="outline pager-step-text"
        disabled={disabled || page * pageSize >= total}
        onClick={() => onChange(page + 1)}
      >
        下一页
      </button>
      {onPageSizeChange && (
        <PageSizeAndJump
          page={page}
          pageSize={pageSize}
          total={total}
          busy={disabled}
          onPageChange={onChange}
          onPageSizeChange={onPageSizeChange}
        />
      )}
    </div>
  );
}
function Feedback({ error, loading }: { error: string; loading: boolean }) {
  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {loading && (
        <p className="empty" role="status">
          正在读取页面数据…
        </p>
      )}
    </>
  );
}
function saveBlob(data: Blob, name: string) {
  const url = URL.createObjectURL(data),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function MonitoringWorkspace() {
  const [draft, setDraft] = useState({
      q: "",
      district: "",
      element: "operating",
    }),
    [query, setQuery] = useState({
      ...draft,
      page: 1,
      pageSize: 10,
      refresh: 0,
    }),
    [auto, setAuto] = useState(false),
    [exportError, setExportError] = useState(""),
    [exporting, setExporting] = useState(false);
  const canExport = useCapability("stations.export");
  const element =
    query.element === "electrical"
      ? "electrical"
      : query.element === "environmental"
        ? "environmental"
        : "operating";
  const { data, error, loading } = useRead<ApiSchemas["MonitorPage"]>(
    query,
    (signal) =>
      typedApi.GET("/api/v1/page-views/monitoring", {
        params: {
          query: {
            q: query.q,
            district: query.district,
            element,
            page: query.page,
            page_size: query.pageSize,
          },
        },
        signal,
        cache: "no-store",
      }),
  );
  useEffect(() => {
    if (
      data &&
      query.page > Math.max(1, Math.ceil(data.total / data.page_size))
    )
      setQuery((q) => ({
        ...q,
        page: Math.max(1, Math.ceil(data.total / data.page_size)),
      }));
  }, [data, query.page]);
  useEffect(() => {
    if (!auto) return;
    const timer = setInterval(
      () => setQuery((q) => ({ ...q, refresh: q.refresh + 1 })),
      60000,
    );
    return () => clearInterval(timer);
  }, [auto]);
  async function download() {
    setExporting(true);
    setExportError("");
    try {
      const r = await typedApi.GET("/api/v1/page-views/monitoring/export", {
        params: { query: { q: query.q, district: query.district, element } },
        parseAs: "blob",
      });
      if (!r.data) throw Error(apiError(r.error, "导出失败"));
      saveBlob(r.data, "ronghub-monitoring.csv");
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "导出失败");
    } finally {
      setExporting(false);
    }
  }
  const reset = { q: "", district: "", element: "operating" };
  const stateLabel = (
    {
      unknown: "未知",
      available: "可用",
      preparing: "准备中",
      unavailable: "不可用",
      faulted: "故障",
      reserved: "已预约",
      finishing: "结束中",
      suspended_ev: "车辆暂停",
      suspended_evse: "设备暂停",
      charging: "充电",
      idle: "空闲",
      offline: "离线",
      fault: "故障",
      occupied: "占用",
    } as Record<string, string>
  );
  return (
    <div className="business-stack">
      <section className="panel prototype-monitor" aria-label="动态监控工作区">
        <div className="panel-title">
          <h2>监控数据</h2>
          <div className="action-row">
            <label className="inline-check">
              <input
                type="checkbox"
                checked={auto}
                onChange={(e) => setAuto(e.target.checked)}
              />
              每分钟刷新
            </label>
            <button
              type="button"
              className="primary"
              disabled={loading}
              onClick={() => setQuery((q) => ({ ...q, refresh: q.refresh + 1 }))}
            >
              更新
            </button>
          </div>
        </div>
        <div className="prototype-metric-row">
          {[
            ["充电站（个）", data ? (data.station_types.charging ?? 0) : "—"],
            ["换电站（个）", data ? (data.station_types.swapping ?? 0) : "—"],
            ["运营设备（个）", data?.equipment_count ?? "—"],
            ["电气设备（个）", "待接入"],
            ["非电环境", "待接入"],
          ].map(([k, v]) => (
            <article key={k}>
              <span>{k}</span>
              <strong>{v}</strong>
            </article>
          ))}
        </div>
        <QueryBar
          busy={loading}
          searchLabel="查询监控"
          resetLabel="重置监控"
          onSearch={() => setQuery({ ...query, ...draft, page: 1 })}
          onReset={() => {
            setDraft(reset);
            setQuery({ ...query, ...reset, page: 1 });
          }}
        >
          <label>
            场站名称
            <input
              aria-label="监控场站名称"
              placeholder="请输入场站名称"
              value={draft.q}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
              maxLength={150}
            />
          </label>
          <label>
            要素类型
            <select
              aria-label="监控要素类别"
              value={draft.element}
              onChange={(e) => setDraft({ ...draft, element: e.target.value })}
            >
              <option value="operating">运营设备</option>
              <option value="electrical">电气设备</option>
              <option value="environmental">非电环境</option>
            </select>
          </label>
          <label>
            所属区域
            <input
              aria-label="监控所属区域"
              placeholder="请输入所属区域"
              value={draft.district}
              onChange={(e) => setDraft({ ...draft, district: e.target.value })}
              maxLength={50}
            />
          </label>
        </QueryBar>
        {canExport && (
          <TableToolbar>
            <button
              type="button"
              className="primary"
              aria-label="导出监控清单"
              disabled={loading || exporting}
              onClick={() => void download()}
            >
              导出
            </button>
          </TableToolbar>
        )}
        <Feedback error={error || exportError} loading={loading} />
        <div className="table-wrap">
          <table className="fit-table">
            <thead>
              <tr>
                {["场站名称", "要素类别", "设备名称", "运行状况", "更新时间"].map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data?.items.map((row) => (
                <tr key={row.id}>
                  <td className="mid">
                    {row.station_name}
                    <small>{row.operator_name}</small>
                  </td>
                  <td className="nowrap">运营设备</td>
                  <td className="mid">
                    {row.equipment_name}
                    <small>
                      {row.equipment_code}
                      {row.connector_code ? ` · 枪 ${row.connector_code}` : ""}
                    </small>
                  </td>
                  <td className="nowrap">{stateLabel[row.state] ?? row.state}</td>
                  <td className="nowrap">{stamp(row.synced_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!loading && data?.total === 0 && (
          <p className="empty">
            {element === "operating"
              ? "暂无符合条件的运营设备"
              : "该类测点尚未接入，未以运营设备替代。"}
          </p>
        )}
        <Pager
          page={query.page}
          pageSize={query.pageSize}
          total={data?.total ?? 0}
          busy={loading}
          onPage={(page) => setQuery({ ...query, page })}
          onPageSize={(pageSize) => setQuery({ ...query, pageSize, page: 1 })}
        />
      </section>
    </div>
  );
}
export function DailyEnergyWorkspace() {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
  }).format(new Date());
  const initial = {
    start_date: today.slice(0, 8) + "01",
    end_date: today,
    source: "",
  };
  const [draft, setDraft] = useState(initial),
    [query, setQuery] = useState({ ...initial, page: 1, page_size: 10 });
  const canExport = useCapability("subsidy.export");
  const [exporting, setExporting] = useState(false),
    [exportError, setExportError] = useState("");
  const { data, error, loading } = useRead<ApiSchemas["DailyEnergyPage"]>(
    query,
    (signal) =>
      typedApi.GET("/api/v1/page-views/daily-energy", {
        params: { query },
        signal,
        cache: "no-store",
      }),
  );
  useEffect(() => {
    if (
      data &&
      query.page > Math.max(1, Math.ceil(data.total / data.page_size))
    )
      setQuery((q) => ({
        ...q,
        page: Math.max(1, Math.ceil(data.total / data.page_size)),
      }));
  }, [data, query.page]);
  async function download() {
    setExporting(true);
    setExportError("");
    try {
      const r = await typedApi.GET("/api/v1/page-views/daily-energy/export", {
        params: {
          query: {
            start_date: query.start_date,
            end_date: query.end_date,
            source: query.source,
          },
        },
        parseAs: "blob",
      });
      if (!r.data) throw Error(apiError(r.error, "导出失败"));
      saveBlob(r.data, "ronghub-daily-energy.csv");
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "导出失败");
    } finally {
      setExporting(false);
    }
  }
  return (
    <div className="business-stack">
      <section className="panel subsidy-stat-view" aria-label="电量与补贴日汇总">
        <div className="panel-title">
          <h2>电量数据</h2>
        </div>
        <QueryBar
          busy={loading}
          searchLabel="查询日汇总"
          onSearch={() => setQuery({ ...query, ...draft, page: 1 })}
          onReset={() => {
            setDraft(initial);
            setQuery({ ...query, ...initial, page: 1 });
          }}
        >
          <div className="query-range">
            <span className="query-range-label">时间区间</span>
            <input
              aria-label="日汇总开始日期"
              type="date"
              required
              value={draft.start_date}
              onChange={(e) => setDraft({ ...draft, start_date: e.target.value })}
            />
            <em>至</em>
            <input
              aria-label="日汇总结束日期"
              type="date"
              required
              value={draft.end_date}
              onChange={(e) => setDraft({ ...draft, end_date: e.target.value })}
            />
          </div>
        </QueryBar>
        {canExport && (
          <TableToolbar>
            <button
              type="button"
              className="primary"
              aria-label="导出日汇总"
              disabled={loading || exporting}
              onClick={() => void download()}
            >
              导出
            </button>
          </TableToolbar>
        )}
        <Feedback error={error || exportError} loading={loading} />
        <div className="table-wrap">
          <table className="fit-table">
            <thead>
              <tr>
                <th>日期</th>
                <th scope="col" className="numeric-cell">电量汇总（度）</th>
                <th scope="col" className="numeric-cell">补贴汇总（元）</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((row) => (
                <tr key={row.day + row.source}>
                  <td>{row.day}</td>
                  <td className="numeric-cell">{row.kwh ?? "—"}</td>
                  <td className="numeric-cell">{row.subsidy_amount ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!loading && data?.total === 0 && (
          <p className="empty">当前条件下暂无日汇总记录</p>
        )}
        <p className="muted subsidy-stat-note">
          电量取站级日报。补贴取所选区间内完整周期的已审定设备日汇算金额，未乘星级系数。缺少对应记录时显示「—」。
        </p>
        <Pager
          page={query.page}
          pageSize={query.page_size}
          total={data?.total ?? 0}
          busy={loading}
          onPage={(page) => setQuery({ ...query, page })}
          onPageSize={(page_size) => setQuery({ ...query, page_size, page: 1 })}
        />
      </section>
    </div>
  );
}
export function StationRanking({
  page,
  onPage,
}: {
  page: number;
  onPage: (page: number) => void;
}) {
  const query = useRef({ page }).current;
  const [applied, setApplied] = useState(query);
  useEffect(() => setApplied({ page }), [page]);
  const { data, error, loading } = useRead<ApiSchemas["RankingPage"]>(
    applied,
    (signal) =>
      typedApi.GET("/api/v1/page-views/station-ranking", {
        params: { query: { page: applied.page, page_size: 5 } },
        signal,
        cache: "no-store",
      }),
  );
  useEffect(() => {
    if (data && page > Math.max(1, Math.ceil(data.total / 5)))
      onPage(Math.max(1, Math.ceil(data.total / 5)));
  }, [data, page, onPage]);
  return (
    <section className="panel station-ranking" aria-label="昨日电量排名">
      <div className="panel-title">
        <div>
          <h2>充电站排名</h2>
          <p>按昨日电量降序；无日电量记录的日期按已完成订单汇总</p>
        </div>
      </div>
      <Feedback error={error} loading={loading} />
      <div className="table-wrap">
        <table className="aligned-records">
          <thead>
            <tr>
              <th>排名</th>
              <th>场站名称</th>
              <th className="numeric-cell">
                今日电量<span className="station-ranking-unit">（度）</span>
              </th>
              <th className="numeric-cell">
                昨日电量<span className="station-ranking-unit">（度）</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data?.items.map((r, i) => (
              <tr key={r.station_id + r.source}>
                <td>{(page - 1) * 5 + i + 1}</td>
                <td>
                  {r.station_name}
                  <small
                    className="station-address station-ranking-source"
                    title={r.from_orders ? `${r.source} · 含订单汇总` : r.source}
                  >
                    {r.source}
                    {r.from_orders && " · 订单汇总"}
                  </small>
                </td>
                <td className="numeric-cell">
                  {r.today_kwh == null
                    ? "未观测"
                    : r.today_kwh
                        .replace(/(\.\d*?)0+$/, "$1")
                        .replace(/\.$/, "")}
                </td>
                <td className="numeric-cell">
                  {r.yesterday_kwh == null
                    ? "未观测"
                    : r.yesterday_kwh
                        .replace(/(\.\d*?)0+$/, "$1")
                        .replace(/\.$/, "")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!loading && data?.total === 0 && (
        <p className="empty">昨日/今日暂无电量记录或已完成订单</p>
      )}
      <div className="publication-pagination">
        <button
          className="outline pager-step-text"
          disabled={loading || page <= 1}
          onClick={() => onPage(page - 1)}
        >
          排名上一页
        </button>
        <span>
          第{page}页 · 共{data?.total ?? 0}条
        </span>
        <button
          className="outline pager-step-text"
          disabled={loading || page * 5 >= (data?.total ?? 0)}
          onClick={() => onPage(page + 1)}
        >
          排名下一页
        </button>
      </div>
    </section>
  );
}
