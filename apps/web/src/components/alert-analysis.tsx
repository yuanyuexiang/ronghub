"use client";

import { useEffect, useState } from "react";
import { Activity, Clock3, Cpu, TriangleAlert } from "lucide-react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
import { Pager, QueryBar, TableToolbar } from "./list-kit";

type Report = ApiSchemas["QualityReport"];
type Group = Report["summary"];
const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());

/** Beijing calendar month or year containing `day`, ending no later than now. */
function window(granularity: "month" | "year", day: string) {
  const [y, m] = day.split("-").map(Number);
  const start = granularity === "month" ? `${y}-${String(m).padStart(2, "0")}-01` : `${y}-01-01`;
  const next =
    granularity === "month"
      ? `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01`
      : `${y + 1}-01-01`;
  const end = new Date(`${next}T00:00:00+08:00`);
  return {
    start_at: `${start}T00:00:00+08:00`,
    end_at: (end.getTime() > Date.now() ? new Date() : end).toISOString(),
  };
}
const share = (group: Group | undefined, dimension: "connectivity" | "operation", state: string) => {
  const value = group?.streams[0]?.axes
    .find((axis) => axis.dimension === dimension)
    ?.states.find((s) => s.state === state)?.share_of_reported_pct;
  return value == null ? "—" : `${Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 2 })}%`;
};
const recovery = (group: Group | undefined) => {
  const value = group?.streams[0]?.faults.average_recovery_elapsed_seconds;
  if (value == null) return "—";
  const minutes = Math.round(Number(value) / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}小时${minutes % 60}分` : `${minutes}分钟`;
};

/** Prototype uvwtlINoh 告警分析: four summary cards and a per-station table. */
export function AlertAnalysis({ onOpenEvents }: { onOpenEvents: () => void }) {
  const revision = usePageRefresh();
  const initial = { granularity: "month" as "month" | "year", day: today(), district: "", operator: "" };
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [districts, setDistricts] = useState<string[]>([]);
  const [operators, setOperators] = useState<{ id: number; name: string }[]>([]);
  const [sources, setSources] = useState<string[]>([]);
  const [source, setSource] = useState("");
  const [data, setData] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const init = { cache: "no-store" as const, signal: controller.signal };
    Promise.all([
      typedApi.GET("/api/v1/map/options", init),
      typedApi.GET("/api/v1/operators", init),
      typedApi.GET("/api/v1/statistics/quality/sources", { ...init, params: { query: { page_size: 100 } } }),
    ])
      .then(([area, companies, found]) => {
        if (controller.signal.aborted) return;
        setDistricts(area.data?.districts ?? []);
        setOperators(companies.data?.items ?? []);
        const names = [...(found.data?.items ?? [])]
          .sort((a, b) => b.station_count - a.station_count)
          .map((item) => item.source);
        setSources(names);
        setSource((current) => current || names[0] || "");
        if (!names.length) setBusy(false);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [revision]);
  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    setBusy(true);
    setError("");
    typedApi
      .GET("/api/v1/statistics/quality", {
        params: {
          query: {
            ...window(query.granularity, query.day),
            source,
            group_by: "station",
            asset_scope: "equipment",
            district: query.district,
            operator_id: query.operator ? Number(query.operator) : undefined,
            page,
            page_size: pageSize,
          },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "告警分析读取失败"));
        setData(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "告警分析读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [query, source, page, pageSize, revision]);
  const summary = data?.summary;
  return (
    <section className="panel record-list prototype-statistics alert-analysis" aria-label="告警分析">
      <QueryBar
        busy={busy}
        rememberFold={false}
        collapseLabel="隐藏"
        searchLabel="查询告警分析"
        resetLabel="重置筛选"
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
          sources.length > 1 ? (
            <label>
              数据来源
              <select aria-label="质量数据来源" value={source} onChange={(e) => setSource(e.target.value)}>
                {sources.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
          ) : undefined
        }
      >
        <div className="query-range">
          <span className="query-range-label">维度</span>
          <select
            aria-label="统计周期"
            value={draft.granularity}
            onChange={(e) => setDraft({ ...draft, granularity: e.target.value as "month" | "year" })}
          >
            <option value="month">月</option>
            <option value="year">年</option>
          </select>
          <input
            aria-label="统计日期"
            type="date"
            max={today()}
            value={draft.day}
            onChange={(e) => setDraft({ ...draft, day: e.target.value })}
          />
        </div>
        <label>
          区域
          <select aria-label="分析区域" value={draft.district} onChange={(e) => setDraft({ ...draft, district: e.target.value })}>
            <option value="">全部</option>
            {districts.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
        <label>
          运营商
          <select aria-label="分析运营商" value={draft.operator} onChange={(e) => setDraft({ ...draft, operator: e.target.value })}>
            <option value="">全部</option>
            {operators.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
      </QueryBar>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="alert-summary" aria-label="统计汇总">
        <h3>统计汇总</h3>
        <div>
          {(
            [
              ["在线率", share(summary, "connectivity", "online"), Activity, "blue"],
              ["故障率", share(summary, "operation", "faulted"), TriangleAlert, "green"],
              ["平均修复时间", recovery(summary), Clock3, "aqua"],
              ["设备总数", summary ? summary.inventory_equipment_count.toLocaleString("zh-CN") : "—", Cpu, "orange"],
            ] as const
          ).map(([name, value, Icon, tone]) => (
            <article key={name}>
              <span>{name}</span>
              <strong>{value}</strong>
              <i className={tone}>
                <Icon size={20} aria-hidden />
              </i>
            </article>
          ))}
        </div>
      </div>
      <TableToolbar>
        <a
          className="outline export-link"
          aria-label="导出当前质量查询"
          href={
            source
              ? `/api/v1/statistics/quality/export?${new URLSearchParams({
                  ...window(query.granularity, query.day),
                  source,
                  group_by: "station",
                  asset_scope: "equipment",
                  district: query.district,
                  ...(query.operator ? { operator_id: query.operator } : {}),
                })}`
              : undefined
          }
        >
          导出
        </a>
        <button type="button" className="outline" onClick={onOpenEvents}>告警明细</button>
        <span className="table-toolbar-note">在线率和故障率按已上报的状态时长计算</span>
      </TableToolbar>
      <div className="table-wrap">
        <table className="fit-table">
          <thead>
            <tr>
              {["场站名称", "运营商", "设备数", "在线率", "故障率", "平均恢复时长"].map((h, index) => (
                <th key={h} className={index >= 2 ? "numeric-cell" : undefined}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(data?.items ?? []).map((row) => (
              <tr key={row.key}>
                <td className="mid">{row.label}</td>
                <td className="mid">{row.operator_name ?? "—"}</td>
                <td className="numeric-cell">{row.inventory_equipment_count}</td>
                <td className="numeric-cell">{share(row, "connectivity", "online")}</td>
                <td className="numeric-cell">{share(row, "operation", "faulted")}</td>
                <td className="numeric-cell">{recovery(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!busy && !error && !(data?.items.length) && <p className="empty">当前条件下没有场站</p>}
      </div>
      <Pager
        page={page}
        pageSize={pageSize}
        total={data?.total ?? 0}
        busy={busy}
        onPage={setPage}
        onPageSize={(size) => {
          setPageSize(size);
          setPage(1);
        }}
      />
    </section>
  );
}
