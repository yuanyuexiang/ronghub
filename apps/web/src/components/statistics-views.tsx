"use client";

import { useEffect, useMemo, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
import { useCapability } from "./permissions";
import { LineChart } from "./line-chart";
import { BarChart } from "./bar-chart";
import { Pager, QueryBar, TableToolbar } from "./list-kit";

type Option = { id: number; name: string };
const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
const monthStart = () => today().slice(0, 8) + "01";
const yearAgo = () => {
  const [y, m] = today().split("-").map(Number);
  const back = new Date(Date.UTC(y, m - 12, 1));
  return back.toISOString().slice(0, 10);
};
const num = (value: string | null | undefined) =>
  value == null ? "—" : Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
const pct = (value: string | null | undefined) => {
  if (value == null) return <span className="muted">—</span>;
  const n = Number(value);
  return (
    <span className={n > 0 ? "trend up" : n < 0 ? "trend down" : "trend"}>
      {n > 0 ? "↗ " : n < 0 ? "↘ " : ""}
      {Math.abs(n).toLocaleString("zh-CN", { maximumFractionDigits: 2 })}%
    </span>
  );
};

function useOptions() {
  const revision = usePageRefresh();
  const [districts, setDistricts] = useState<string[]>([]);
  const [operators, setOperators] = useState<Option[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const init = { cache: "no-store" as const, signal: controller.signal };
    Promise.all([typedApi.GET("/api/v1/map/options", init), typedApi.GET("/api/v1/operators", init)])
      .then(([area, companies]) => {
        if (controller.signal.aborted) return;
        setDistricts(area.data?.districts ?? []);
        setOperators(companies.data?.items ?? []);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [revision]);
  return { districts, operators };
}

function useStations(district: string, operatorId: string) {
  const [stations, setStations] = useState<Option[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    typedApi
      .GET("/api/v1/map/stations", {
        params: {
          query: {
            location: "all",
            page_size: 100,
            district: district || undefined,
            operator_id: operatorId ? Number(operatorId) : undefined,
          },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data }) => {
        if (!controller.signal.aborted) setStations(data?.items ?? []);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [district, operatorId]);
  return stations;
}

function download(name: string, header: string[], rows: (string | number | null)[][]) {
  const cell = (v: string | number | null) => {
    const text = v == null ? "" : String(v);
    const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const body = "﻿" + [header, ...rows].map((r) => r.map(cell).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([body], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}-${today()}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Shell({
  title,
  children,
  error,
}: {
  title: string;
  children: React.ReactNode;
  error: string;
}) {
  return (
    <section className="panel prototype-statistics" aria-label={title}>
      <div className="panel-title">
        <h2>{title}</h2>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {children}
    </section>
  );
}

/** 建站统计（区域 / 运营商）: prototype UcZqdnYOi, F7sKSE-r8. */
function Construction({ dimension }: { dimension: "district" | "operator" }) {
  const revision = usePageRefresh();
  const canExport = useCapability("statistics.export");
  const { districts, operators } = useOptions();
  const initial = { granularity: "month" as "month" | "year", date: today(), key: "" };
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [data, setData] = useState<ApiSchemas["ConstructionReport"] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    typedApi
      .GET("/api/v1/statistics/construction", {
        params: {
          query: {
            dimension,
            granularity: query.granularity,
            period_date: query.date,
            district: dimension === "district" ? query.key || undefined : undefined,
            operator_id: dimension === "operator" && query.key ? Number(query.key) : undefined,
          },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "建站统计读取失败"));
        setData(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "建站统计读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [dimension, query, revision]);
  const rows = data?.rows ?? [];
  const nameTitle = dimension === "district" ? "区域名称" : "运营商名称";
  const title = dimension === "district" ? "建站统计（区域）" : "建站统计（运营商）";
  return (
    <Shell title={title} error={error}>
      <QueryBar
        busy={busy}
        searchLabel="查询统计"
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
            value={draft.date}
            onChange={(e) => setDraft({ ...draft, date: e.target.value })}
          />
        </div>
        <label>
          {dimension === "district" ? "选择区域" : "运营商"}
          <select
            aria-label={dimension === "district" ? "统计区域" : "统计运营商"}
            value={draft.key}
            onChange={(e) => setDraft({ ...draft, key: e.target.value })}
          >
            <option value="">全部</option>
            {dimension === "district"
              ? districts.map((d) => <option key={d}>{d}</option>)
              : operators.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
          </select>
        </label>
      </QueryBar>
      {canExport && (
        <TableToolbar>
          <button
            className="primary"
            aria-label="导出建站统计CSV"
            disabled={busy || !rows.length}
            onClick={() =>
              download(title, [nameTitle, "排名", "场站数", "场站数环比(%)", "场站数同比(%)", "总功率(kW)", "总功率环比(%)", "总功率同比(%)"], rows.map((r) => [r.name, r.rank, r.stations, r.stations_mom_pct, r.stations_yoy_pct, r.power_kw, r.power_mom_pct, r.power_yoy_pct]))
            }
          >
            导出
          </button>
          {data && (
            <span className="table-toolbar-note">
              统计截至 {data.period_end}，环比对比 {data.previous_end}，同比对比 {data.year_ago_end}
            </span>
          )}
        </TableToolbar>
      )}
      {rows.length > 0 && (
        <BarChart
          label={`${dimension === "district" ? "区域" : "运营商"}场站数排名（前 10）`}
          unit="座"
          items={[...rows]
            .sort((a, b) => b.stations - a.stations)
            .map((r) => ({ label: r.name, value: r.stations }))}
        />
      )}
      <div className="table-wrap">
        <table className="fit-table">
          <thead>
            <tr>
              {[nameTitle, "排名", "场站数", "场站数环比", "场站数同比", "总功率（kW）", "总功率环比", "总功率同比"].map((h, index) => (
                <th key={h} className={index ? "numeric-cell" : undefined}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice((page - 1) * pageSize, page * pageSize).map((r) => (
              <tr key={r.key}>
                <td className="mid">{r.name}</td>
                <td className="numeric-cell">{r.rank}</td>
                <td className="numeric-cell">{r.stations}</td>
                <td className="numeric-cell">{pct(r.stations_mom_pct)}</td>
                <td className="numeric-cell">{pct(r.stations_yoy_pct)}</td>
                <td className="numeric-cell">{num(r.power_kw)}</td>
                <td className="numeric-cell">{pct(r.power_mom_pct)}</td>
                <td className="numeric-cell">{pct(r.power_yoy_pct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!busy && !rows.length && <p className="empty">当前条件下没有建站数据</p>}
      </div>
      <Pager page={page} pageSize={pageSize} total={rows.length} busy={busy} onPage={setPage} onPageSize={(s) => { setPageSize(s); setPage(1); }} />
    </Shell>
  );
}

/** 利用率统计: prototype 5V43GjU5J. */
function Utilization() {
  const revision = usePageRefresh();
  const canExport = useCapability("statistics.export");
  const { districts, operators } = useOptions();
  const initial = {
    granularity: "month" as "week" | "month" | "year",
    start: yearAgo(),
    end: today(),
    district: "",
    operator: "",
    station: "",
  };
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial);
  const stations = useStations(draft.district, draft.operator);
  const [data, setData] = useState<ApiSchemas["UtilizationReport"] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    typedApi
      .GET("/api/v1/statistics/utilization", {
        params: {
          query: {
            granularity: query.granularity,
            start_date: query.start,
            end_date: query.end,
            district: query.district || undefined,
            operator_id: query.operator ? Number(query.operator) : undefined,
            station_id: query.station ? Number(query.station) : undefined,
          },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "利用率统计读取失败"));
        setData(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "利用率统计读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [query, revision]);
  const rows = data?.rows ?? [];
  const value = (v: string | null) => (v == null ? "—" : `${num(v)}%`);
  return (
    <Shell title="利用率统计" error={error}>
      <QueryBar
        busy={busy}
        searchLabel="查询统计"
        resetLabel="重置筛选"
        onSearch={() => setQuery({ ...draft })}
        onReset={() => {
          setDraft(initial);
          setQuery(initial);
        }}
      >
        <div className="query-range">
          <span className="query-range-label">维度</span>
          <select
            aria-label="统计周期"
            value={draft.granularity}
            onChange={(e) => setDraft({ ...draft, granularity: e.target.value as "week" | "month" | "year" })}
          >
            <option value="week">周</option>
            <option value="month">月</option>
            <option value="year">年</option>
          </select>
          <input aria-label="统计开始日期" type="date" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
          <em>至</em>
          <input aria-label="统计结束日期" type="date" max={today()} value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} />
        </div>
        <label>
          区域
          <select aria-label="统计区域" value={draft.district} onChange={(e) => setDraft({ ...draft, district: e.target.value, station: "" })}>
            <option value="">全部</option>
            {districts.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
        <label>
          运营商
          <select aria-label="统计运营商" value={draft.operator} onChange={(e) => setDraft({ ...draft, operator: e.target.value, station: "" })}>
            <option value="">请选择</option>
            {operators.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          场站
          <select aria-label="统计场站" value={draft.station} onChange={(e) => setDraft({ ...draft, station: e.target.value })}>
            <option value="">请选择</option>
            {stations.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      </QueryBar>
      {canExport && (
        <TableToolbar>
          <button
            className="primary"
            disabled={busy || !rows.length}
            onClick={() =>
              download("利用率统计", ["统计区间", "区域设备平均利用率(%)", "运营商设备平均利用率(%)", "场站设备平均利用率(%)"], rows.map((r) => [r.period, r.district_pct, r.operator_pct, r.station_pct]))
            }
          >
            导出
          </button>
          <span className="table-toolbar-note">利用率 = 已完成充电时长 ÷（枪数 × 统计时长）；未选择的运营商、场站显示 —</span>
        </TableToolbar>
      )}
      {rows.length > 0 && (
        <div className="statistics-chart">
          <LineChart
            label="设备平均利用率走势"
            unit="%"
            labels={rows.map((r) => r.period)}
            series={(
              [
                ["区域设备平均利用率", "district_pct"],
                ["运营商设备平均利用率", "operator_pct"],
                ["场站设备平均利用率", "station_pct"],
              ] as const
            )
              .map(([name, key]) => ({
                name,
                values: rows.map((r) => (r[key] == null ? null : Number(r[key]))),
              }))
              .filter((series) => series.values.some((v) => v != null))}
          />
        </div>
      )}
      <div className="table-wrap">
        <table className="fit-table">
          <thead>
            <tr>
              {["统计区间", "区域设备平均利用率", "运营商设备平均利用率", "场站设备平均利用率"].map((h, index) => (
                <th key={h} className={index ? "numeric-cell" : undefined}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.period}>
                <td>{r.period}</td>
                <td className="numeric-cell">{value(r.district_pct)}</td>
                <td className="numeric-cell">{value(r.operator_pct)}</td>
                <td className="numeric-cell">{value(r.station_pct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Shell>
  );
}

type Energy = ApiSchemas["EnergyStatistics"];
function useEnergy(query: Record<string, string | number | undefined>, revision: number) {
  const [data, setData] = useState<Energy | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify(query);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    const q = JSON.parse(key);
    typedApi
      .GET("/api/v1/statistics", { params: { query: q }, signal: controller.signal, cache: "no-store" })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "统计读取失败"));
        setData(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "统计读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [key, revision]);
  return { data, error, busy };
}

/** 充电量统计: prototype dUvfGCFQ5 — ranking by region or station. */
function EnergyRanking() {
  const revision = usePageRefresh();
  const canExport = useCapability("statistics.export");
  const initial = { dimension: "district" as "district" | "station", start: monthStart(), end: today() };
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const { data, error, busy } = useEnergy(
    { start_date: query.start, end_date: query.end, dimension: query.dimension, granularity: "day" },
    revision,
  );
  const rows = useMemo(() => {
    if (!data) return [];
    const list =
      query.dimension === "district"
        ? data.dimension_ranking.map((r) => ({ name: r.name, kwh: r.kwh }))
        : data.ranking.map((r) => ({ name: r.name, kwh: r.kwh }));
    return [...list]
      .sort((a, b) => Number(b.kwh ?? -1) - Number(a.kwh ?? -1))
      .map((r, i) => ({ ...r, rank: r.kwh == null ? null : i + 1 }));
  }, [data, query.dimension]);
  return (
    <Shell title="充电量统计" error={error}>
      <QueryBar
        busy={busy}
        searchLabel="查询统计"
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
      >
        <label>
          维度
          <select aria-label="统计排名维度" value={draft.dimension} onChange={(e) => setDraft({ ...draft, dimension: e.target.value as "district" | "station" })}>
            <option value="district">区域</option>
            <option value="station">场站</option>
          </select>
        </label>
        <div className="query-range">
          <span className="query-range-label">区间</span>
          <input aria-label="统计开始日期" type="date" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
          <em>至</em>
          <input aria-label="统计结束日期" type="date" max={today()} value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} />
        </div>
      </QueryBar>
      {canExport && (
        <TableToolbar>
          <button
            className="primary"
            aria-label="导出电量排名CSV"
            disabled={busy || !rows.length}
            onClick={() => download("充电量统计", ["统计维度", "充电量(度)", "排名"], rows.map((r) => [r.name, r.kwh, r.rank]))}
          >
            导出
          </button>
          {data?.total_kwh != null && <span className="table-toolbar-note">区间累计充电量 {num(data.total_kwh)} 度</span>}
        </TableToolbar>
      )}
      {rows.length > 0 && (
        <BarChart
          label={`${query.dimension === "district" ? "区域" : "场站"}充电量排名（前 10）`}
          unit="度"
          items={rows.map((r) => ({
            label: r.name,
            value: r.kwh == null ? null : Number(r.kwh),
            display: r.kwh == null ? undefined : num(r.kwh),
          }))}
        />
      )}
      <div className="table-wrap">
        <table className="fit-table">
          <thead>
            <tr>
              <th>统计维度</th>
              <th className="numeric-cell">充电量（度）</th>
              <th className="numeric-cell">排名</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice((page - 1) * pageSize, page * pageSize).map((r) => (
              <tr key={r.name}>
                <td className="mid">{r.name}</td>
                <td className="numeric-cell">{num(r.kwh)}</td>
                <td className="numeric-cell">{r.rank ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} pageSize={pageSize} total={rows.length} busy={busy} onPage={setPage} onPageSize={(s) => { setPageSize(s); setPage(1); }} />
    </Shell>
  );
}

/** 用电分析: prototype kuqUW6U9F — monthly/yearly energy with 环比 and 同比. */
function shiftYear(day: string) {
  return `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`;
}
function change(now: number | null, before: number | null | undefined) {
  if (now == null || before == null || before === 0) return null;
  return String(((now - before) * 100) / before);
}
function PowerAnalysis() {
  const revision = usePageRefresh();
  const canExport = useCapability("statistics.export");
  const initial = { granularity: "month" as "month" | "year", start: yearAgo(), end: today() };
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial);
  const current = useEnergy(
    { start_date: query.start, end_date: query.end, granularity: query.granularity, dimension: "station" },
    revision,
  );
  const lastYear = useEnergy(
    {
      start_date: shiftYear(query.start),
      end_date: shiftYear(query.end),
      granularity: query.granularity,
      dimension: "station",
    },
    revision,
  );
  const { data, error, busy } = current;
  const timeline = data?.timeline ?? [];
  const value = (kwh: string | null | undefined) => (kwh == null ? null : Number(kwh));
  const earlier = new Map(
    (lastYear.data?.timeline ?? []).map((t) => [`${Number(t.period.slice(0, 4)) + 1}${t.period.slice(4)}`, value(t.kwh)]),
  );
  // 环比 against the adjacent period, 同比 against the same period a year earlier.
  const computed = timeline.map((t, i) => ({
    period: t.period,
    kwh: t.kwh,
    mom: change(value(t.kwh), i ? value(timeline[i - 1].kwh) : null),
    yoy: change(value(t.kwh), earlier.get(t.period)),
  }));
  const rows = [...computed].reverse();
  return (
    <Shell title="用电分析" error={error}>
      <QueryBar
        busy={busy}
        searchLabel="查询统计"
        resetLabel="重置筛选"
        onSearch={() => setQuery({ ...draft })}
        onReset={() => {
          setDraft(initial);
          setQuery(initial);
        }}
      >
        <div className="query-range">
          <span className="query-range-label">维度</span>
          <select aria-label="统计周期" value={draft.granularity} onChange={(e) => setDraft({ ...draft, granularity: e.target.value as "month" | "year" })}>
            <option value="month">月</option>
            <option value="year">年</option>
          </select>
          <input aria-label="统计开始日期" type="date" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
          <em>~</em>
          <input aria-label="统计结束日期" type="date" max={today()} value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} />
        </div>
      </QueryBar>
      {canExport && (
        <TableToolbar>
          <button
            className="primary"
            aria-label="导出周期分析CSV"
            disabled={busy || !rows.length}
            onClick={() =>
              download(
                "用电分析",
                ["区间", "充电量(度)", "电量环比(%)", "电量同比(%)"],
                rows.map((r) => [r.period, r.kwh, r.mom == null ? null : Number(r.mom).toFixed(2), r.yoy == null ? null : Number(r.yoy).toFixed(2)]),
              )
            }
          >
            导出
          </button>
          <span className="table-toolbar-note">环比对比上一周期，同比对比上年同期；当前周期未结束时按已观测电量计算</span>
        </TableToolbar>
      )}
      <div className="chart-card">
        <LineChart
          label="充电量走势（度）"
          labels={timeline.map((t) => t.period)}
          series={[{ name: "充电量", values: timeline.map((t) => value(t.kwh)) }]}
          unit="度"
          height={240}
        />
      </div>
      <div className="table-wrap">
        <table className="fit-table">
          <thead>
            <tr>
              <th>区间</th>
              <th className="numeric-cell">充电量（度）</th>
              <th className="numeric-cell">电量环比</th>
              <th className="numeric-cell">电量同比</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.period}>
                <td>{r.period}</td>
                <td className="numeric-cell">{num(r.kwh)}</td>
                <td className="numeric-cell">{pct(r.mom)}</td>
                <td className="numeric-cell">{pct(r.yoy)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Shell>
  );
}

export function PrototypeStatistics({ view }: { view: string }) {
  if (view === "district" || view === "operator") return <Construction key={view} dimension={view} />;
  if (view === "utilization") return <Utilization />;
  if (view === "power") return <PowerAnalysis />;
  return <EnergyRanking />;
}

/** 充电时段统计: prototype LBxMmsc6o — orders and energy by start hour. */
export function HourlyStatistics() {
  const revision = usePageRefresh();
  const canExport = useCapability("statistics.export");
  const { districts, operators } = useOptions();
  const initial = { start: monthStart(), end: today(), district: "", operator: "", station: "" };
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial);
  const stations = useStations(draft.district, draft.operator);
  const [data, setData] = useState<ApiSchemas["HourlyReport"] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    typedApi
      .GET("/api/v1/statistics/hourly", {
        params: {
          query: {
            start_date: query.start,
            end_date: query.end,
            district: query.district || undefined,
            operator_id: query.operator ? Number(query.operator) : undefined,
            station_id: query.station ? Number(query.station) : undefined,
          },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "充电时段读取失败"));
        setData(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "充电时段读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [query, revision]);
  const rows = data?.rows ?? [];
  const label = (h: number) => `${String(h).padStart(2, "0")}:00-${String(h + 1).padStart(2, "0")}:00`;
  return (
    <Shell title="充电时段分布" error={error}>
      <QueryBar
        busy={busy}
        searchLabel="查询充电时段"
        resetLabel="重置筛选"
        onSearch={() => setQuery({ ...draft })}
        onReset={() => {
          setDraft(initial);
          setQuery(initial);
        }}
      >
        <div className="query-range">
          <span className="query-range-label">区间</span>
          <input aria-label="时段开始日期" type="date" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
          <em>至</em>
          <input aria-label="时段结束日期" type="date" max={today()} value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} />
        </div>
        <label>
          区域
          <select aria-label="时段区域" value={draft.district} onChange={(e) => setDraft({ ...draft, district: e.target.value, station: "" })}>
            <option value="">全部</option>
            {districts.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
        <label>
          运营商
          <select aria-label="时段运营商" value={draft.operator} onChange={(e) => setDraft({ ...draft, operator: e.target.value, station: "" })}>
            <option value="">全部</option>
            {operators.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          场站
          <select aria-label="时段场站" value={draft.station} onChange={(e) => setDraft({ ...draft, station: e.target.value })}>
            <option value="">全部</option>
            {stations.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      </QueryBar>
      {canExport && (
        <TableToolbar>
          <button
            className="primary"
            aria-label="导出当前时段查询"
            disabled={busy || !rows.length}
            onClick={() => download("充电时段统计", ["时段", "充电量(度)", "充电次数"], rows.map((r) => [label(r.hour), r.kwh, r.orders]))}
          >
            导出
          </button>
          <span className="table-toolbar-note">按已完成订单的开始时间（北京时间）归入时段</span>
        </TableToolbar>
      )}
      <div className="chart-card">
        <LineChart
          label="各时段充电量（度）"
          labels={rows.map((r) => String(r.hour))}
          series={[{ name: "充电量", values: rows.map((r) => Number(r.kwh)) }]}
          unit="度"
          height={220}
        />
      </div>
      <div className="table-wrap">
        <table className="fit-table">
          <thead>
            <tr>
              <th>时段</th>
              <th className="numeric-cell">充电量（度）</th>
              <th className="numeric-cell">充电次数</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.hour}>
                <td>{label(r.hour)}</td>
                <td className="numeric-cell">{num(r.kwh)}</td>
                <td className="numeric-cell">{r.orders}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Shell>
  );
}
