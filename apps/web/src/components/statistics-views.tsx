"use client";

import { Download } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
import { useCapability } from "./permissions";
import { LineChart } from "./line-chart";
import { Pager, QueryBar, TableToolbar } from "./list-kit";

type Option = { id: number; name: string };
type Period = "month" | "year";
type DateRange = { start: string; end: string };
type Location = { district: string; operator: string; station: string };
const allLocations: Location = { district: "", operator: "", station: "" };
const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(
    new Date(),
  );
const monthStart = () => today().slice(0, 8) + "01";
const yearAgo = () => {
  const [year, month] = today().split("-").map(Number);
  return new Date(Date.UTC(year, month - 12, 1)).toISOString().slice(0, 10);
};
const num = (value: string | null | undefined) =>
  value == null
    ? "—"
    : Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 2 });

function pct(value: string | null | undefined) {
  if (value == null) return <span className="muted">—</span>;
  const number = Number(value);
  const text = `${num(String(Math.abs(number)))}%`;
  return (
    <span
      className={number > 0 ? "trend up" : number < 0 ? "trend down" : "trend"}
    >
      {number > 0 ? "+" : number < 0 ? "−" : ""}
      {text}
    </span>
  );
}

function useOptions() {
  const revision = usePageRefresh();
  const [districts, setDistricts] = useState<string[]>([]);
  const [operators, setOperators] = useState<Option[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const init = { cache: "no-store" as const, signal: controller.signal };
    Promise.all([
      typedApi.GET("/api/v1/map/options", init),
      typedApi.GET("/api/v1/operators", init),
    ])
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

function useStations(district: string, operator: string) {
  const revision = usePageRefresh();
  const [result, setResult] = useState<{
    scope: string;
    items: Option[];
    error: string;
  }>();
  const scope = JSON.stringify([district, operator, revision]);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const items: Option[] = [];
      const pageSize = 100;
      let page = 1;
      while (!controller.signal.aborted) {
        const { data, error } = await typedApi.GET("/api/v1/map/stations", {
          params: {
            query: {
              location: "all",
              page,
              page_size: pageSize,
              district: district || undefined,
              operator_id: operator ? Number(operator) : undefined,
            },
          },
          signal: controller.signal,
          cache: "no-store",
        });
        if (!data) throw new Error(apiError(error, "场站读取失败"));
        items.push(...data.items);
        if (!data.items.length || page * pageSize >= data.total) break;
        page += 1;
      }
      if (!controller.signal.aborted) setResult({ scope, items, error: "" });
    }
    load().catch((error: unknown) => {
      if (!controller.signal.aborted)
        setResult({
          scope,
          items: [],
          error: error instanceof Error ? error.message : "场站读取失败",
        });
    });
    return () => controller.abort();
  }, [scope, district, operator]);
  return result?.scope === scope ? result : undefined;
}

function useReport<T>(
  load: (signal: AbortSignal) => Promise<{ data?: T; error?: unknown }>,
  failureText: string,
) {
  const revision = usePageRefresh();
  const [result, setResult] = useState<{
    load: typeof load;
    revision: number;
    data: T | null;
    error: string;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal)
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (data == null) throw new Error(apiError(error, failureText));
        setResult({ load, revision, data, error: "" });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setResult({
            load,
            revision,
            data: null,
            error: error instanceof Error ? error.message : failureText,
          });
      });
    return () => controller.abort();
  }, [load, revision, failureText]);
  const busy = result?.load !== load || result.revision !== revision;
  return {
    data: busy ? null : result.data,
    error: busy ? "" : result.error,
    busy,
  };
}

function download(
  name: string,
  header: string[],
  rows: (string | number | null)[][],
) {
  const cell = (value: string | number | null) => {
    const text = value == null ? "" : String(value);
    const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const body =
    "\uFEFF" +
    [header, ...rows].map((row) => row.map(cell).join(",")).join("\n");
  const url = URL.createObjectURL(
    new Blob([body], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}-${today()}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Report({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="prototype-statistics" aria-label={title}>
      <h2 className="sr-only">{title}</h2>
      {children}
    </section>
  );
}

function ReportFilters({
  children,
  ...props
}: Omit<React.ComponentProps<typeof QueryBar>, "rememberFold">) {
  return (
    <div className="panel statistics-filters">
      <QueryBar rememberFold={false} {...props}>
        {children}
      </QueryBar>
    </div>
  );
}

function PeriodField({
  value,
  onChange,
}: {
  value: Period;
  onChange: (value: Period) => void;
}) {
  return (
    <label className="statistics-dimension">
      维度
      <select
        aria-label="统计周期"
        value={value}
        onChange={(event) => onChange(event.target.value as Period)}
      >
        <option value="month">月</option>
        <option value="year">年</option>
      </select>
    </label>
  );
}

function DateRangeField({
  start,
  end,
  onChange,
  label = "统计",
}: DateRange & { onChange: (dates: DateRange) => void; label?: string }) {
  return (
    <div className="query-range" role="group" aria-label="区间">
      <span className="query-range-label">区间</span>
      <input
        required
        type="date"
        aria-label={`${label}开始日期`}
        max={end || today()}
        value={start}
        onChange={(event) => onChange({ start: event.target.value, end })}
      />
      <em aria-hidden="true">至</em>
      <input
        required
        type="date"
        aria-label={`${label}结束日期`}
        min={start || undefined}
        max={today()}
        value={end}
        onChange={(event) => onChange({ start, end: event.target.value })}
      />
    </div>
  );
}

function LocationFields({
  value,
  onChange,
  label = "统计",
}: {
  value: Location;
  onChange: (location: Location) => void;
  label?: string;
}) {
  const { districts, operators } = useOptions();
  const stations = useStations(value.district, value.operator);
  return (
    <>
      <label>
        区域
        <select
          aria-label={`${label}区域`}
          value={value.district}
          onChange={(event) =>
            onChange({ ...value, district: event.target.value, station: "" })
          }
        >
          <option value="">全部区域</option>
          {districts.map((district) => (
            <option key={district}>{district}</option>
          ))}
        </select>
      </label>
      <label>
        运营商
        <select
          aria-label={`${label}运营商`}
          value={value.operator}
          onChange={(event) =>
            onChange({ ...value, operator: event.target.value, station: "" })
          }
        >
          <option value="">全部运营商</option>
          {operators.map((operator) => (
            <option key={operator.id} value={operator.id}>
              {operator.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        场站
        <select
          aria-label={`${label}场站`}
          value={value.station}
          disabled={!stations || Boolean(stations.error)}
          onChange={(event) =>
            onChange({ ...value, station: event.target.value })
          }
        >
          <option value="">
            {stations ? stations.error || "全部场站" : "正在读取场站…"}
          </option>
          {stations?.items.map((station) => (
            <option key={station.id} value={station.id}>
              {station.name}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

function ReportResults({
  title,
  columns,
  rows,
  note,
  error,
  busy,
  queryKey,
  exportLabel,
  exportRows,
  chart,
}: {
  title: string;
  columns: string[];
  rows: { key: string; cells: ReactNode[] }[];
  note?: ReactNode;
  error: string;
  busy: boolean;
  queryKey?: object;
  exportLabel: string;
  exportRows: () => void;
  chart?: ReactNode;
}) {
  const canExport = useCapability("statistics.export");
  const [pageSize, setPageSize] = useState(10);
  const [page, setPage] = useState({ queryKey, number: 1 });
  const currentPage =
    page.queryKey === queryKey
      ? Math.min(page.number, Math.max(1, Math.ceil(rows.length / pageSize)))
      : 1;
  const visibleRows =
    queryKey === undefined
      ? rows
      : rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  return (
    <section
      className="panel statistics-results"
      aria-label={title}
      aria-busy={busy}
    >
      <div className="statistics-results-heading">
        <div>
          <h3>{title}</h3>
          {note && <p>{note}</p>}
        </div>
        {canExport && (
          <TableToolbar>
            <button
              type="button"
              className="outline"
              aria-label={exportLabel}
              disabled={busy || Boolean(error) || !rows.length}
              onClick={exportRows}
            >
              <Download size={16} aria-hidden="true" />
              导出
            </button>
          </TableToolbar>
        )}
      </div>
      {chart}
      <div className="table-wrap" role="region" aria-label={`${title}表格`} tabIndex={0}>
        <table className="fit-table compact-list-table" aria-label={title}>
          <thead>
            <tr>
              {columns.map((column, index) => (
                <th
                  key={column}
                  scope="col"
                  className={index > 0 ? "numeric-cell" : undefined}
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map(({ key, cells }) => (
              <tr key={key}>
                {cells.map((cell, index) => (
                  <td
                    key={columns[index]}
                    className={index > 0 ? "numeric-cell" : "record-list-key"}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
            {!visibleRows.length && (
              <tr>
                <td colSpan={columns.length} className="statistics-table-state">
                  {error ? (
                    <span role="alert">{error}</span>
                  ) : busy ? (
                    "正在读取统计结果…"
                  ) : (
                    "当前条件下暂无数据"
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {queryKey !== undefined && (
        <Pager
          page={currentPage}
          pageSize={pageSize}
          total={rows.length}
          busy={busy}
          onPage={(number) => setPage({ queryKey, number })}
          onPageSize={(size) => {
            setPageSize(size);
            setPage({ queryKey, number: 1 });
          }}
        />
      )}
    </section>
  );
}

function Construction({ dimension }: { dimension: "district" | "operator" }) {
  const { districts, operators } = useOptions();
  const initial = {
    granularity: "month" as Period,
    period: today().slice(0, 7),
    key: "",
  };
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial);
  const { data, error, busy } = useReport(
    useCallback(
      (signal: AbortSignal) =>
        typedApi.GET("/api/v1/statistics/construction", {
          params: {
            query: {
              dimension,
              granularity: query.granularity,
              period_date:
                query.granularity === "month"
                  ? `${query.period}-01`
                  : `${query.period.padStart(4, "0")}-01-01`,
              district:
                dimension === "district" ? query.key || undefined : undefined,
              operator_id:
                dimension === "operator" && query.key
                  ? Number(query.key)
                  : undefined,
            },
          },
          signal,
          cache: "no-store",
        }),
      [dimension, query],
    ),
    "建站统计读取失败",
  );
  const rows = data?.rows ?? [];
  const isDistrict = dimension === "district";
  const nameTitle = isDistrict ? "区域名称" : "运营商名称";
  const title = isDistrict ? "建站统计（区域）" : "建站统计（运营商）";
  const columns = [
    nameTitle,
    "排名",
    "场站数",
    "场站数环比",
    "场站数同比",
    "总功率（kW）",
    "总功率环比",
    "总功率同比",
  ];
  return (
    <Report title={title}>
      <ReportFilters
        busy={busy}
        searchLabel="查询统计"
        resetLabel="重置筛选"
        onSearch={() => setQuery({ ...draft })}
        onReset={() => {
          setDraft(initial);
          setQuery(initial);
        }}
      >
        <PeriodField
          value={draft.granularity}
          onChange={(granularity) =>
            setDraft({
              ...draft,
              granularity,
              period:
                granularity === "year"
                  ? draft.period.slice(0, 4)
                  : `${(draft.period || today().slice(0, 4)).padStart(4, "0")}-${today().slice(5, 7)}`,
            })
          }
        />
        {draft.granularity === "month" ? (
          <label>
            统计月份
            <input
              aria-label="统计月份"
              type="month"
              required
              max={today().slice(0, 7)}
              pattern="[0-9]{4}-(0[1-9]|1[0-2])"
              placeholder="YYYY-MM"
              value={draft.period}
              onChange={(event) =>
                setDraft({ ...draft, period: event.target.value })
              }
            />
          </label>
        ) : (
          <label>
            统计年份
            <input
              aria-label="统计年份"
              type="number"
              required
              min={2}
              max={today().slice(0, 4)}
              value={draft.period}
              onChange={(event) =>
                setDraft({ ...draft, period: event.target.value })
              }
            />
          </label>
        )}
        <label>
          {isDistrict ? "选择区域" : "运营商"}
          <select
            aria-label={isDistrict ? "统计区域" : "统计运营商"}
            value={draft.key}
            onChange={(event) =>
              setDraft({ ...draft, key: event.target.value })
            }
          >
            <option value="">{isDistrict ? "全部区域" : "全部运营商"}</option>
            {isDistrict
              ? districts.map((district) => (
                  <option key={district}>{district}</option>
                ))
              : operators.map((operator) => (
                  <option key={operator.id} value={operator.id}>
                    {operator.name}
                  </option>
                ))}
          </select>
        </label>
      </ReportFilters>
      <ReportResults
        title="建站统计结果"
        columns={columns}
        error={error}
        busy={busy}
        queryKey={query}
        note={
          data && (
            <>
              统计截至 <time>{data.period_end}</time> · 环比对比{" "}
              <time>{data.previous_end}</time> · 同比对比{" "}
              <time>{data.year_ago_end}</time>
            </>
          )
        }
        rows={rows.map((row) => ({
          key: row.key,
          cells: [
            row.name,
            row.rank,
            row.stations,
            pct(row.stations_mom_pct),
            pct(row.stations_yoy_pct),
            num(row.power_kw),
            pct(row.power_mom_pct),
            pct(row.power_yoy_pct),
          ],
        }))}
        exportLabel="导出建站统计CSV"
        exportRows={() =>
          download(
            title,
            [
              nameTitle,
              "排名",
              "场站数",
              "场站数环比(%)",
              "场站数同比(%)",
              "总功率(kW)",
              "总功率环比(%)",
              "总功率同比(%)",
            ],
            rows.map((row) => [
              row.name,
              row.rank,
              row.stations,
              row.stations_mom_pct,
              row.stations_yoy_pct,
              row.power_kw,
              row.power_mom_pct,
              row.power_yoy_pct,
            ]),
          )
        }
      />
    </Report>
  );
}

const locationQuery = ({ district, operator, station }: Location) => ({
  district: district || undefined,
  operator_id: operator ? Number(operator) : undefined,
  station_id: station ? Number(station) : undefined,
});

function Utilization() {
  const initial = {
    granularity: "month" as Period,
    start: yearAgo(),
    end: today(),
    ...allLocations,
  };
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial);
  const { data, error, busy } = useReport(
    useCallback(
      (signal: AbortSignal) =>
        typedApi.GET("/api/v1/statistics/utilization", {
          params: {
            query: {
              granularity: query.granularity,
              start_date: query.start,
              end_date: query.end,
              ...locationQuery(query),
            },
          },
          signal,
          cache: "no-store",
        }),
      [query],
    ),
    "利用率统计读取失败",
  );
  const rows = [...(data?.rows ?? [])].reverse();
  const percent = (value: string | null) =>
    value == null ? "—" : `${num(value)}%`;
  const columns = [
    "统计区间",
    "区域设备平均利用率",
    "运营商设备平均利用率",
    "场站设备平均利用率",
  ];
  return (
    <Report title="利用率统计">
      <ReportFilters
        busy={busy}
        searchLabel="查询统计"
        resetLabel="重置筛选"
        onSearch={() => setQuery({ ...draft })}
        onReset={() => {
          setDraft(initial);
          setQuery(initial);
        }}
      >
        <PeriodField
          value={draft.granularity}
          onChange={(granularity) => setDraft({ ...draft, granularity })}
        />
        <DateRangeField
          start={draft.start}
          end={draft.end}
          onChange={(range) => setDraft({ ...draft, ...range })}
        />
        <LocationFields
          value={draft}
          onChange={(location) => setDraft({ ...draft, ...location })}
        />
      </ReportFilters>
      <ReportResults
        title="利用率统计结果"
        columns={columns}
        error={error}
        busy={busy}
        queryKey={query}
        note="利用率 = 已完成充电时长 ÷（枪数 × 统计时长）。未选择的运营商、场站显示为 —。"
        rows={rows.map((row) => ({
          key: row.period,
          cells: [
            row.period,
            percent(row.district_pct),
            percent(row.operator_pct),
            percent(row.station_pct),
          ],
        }))}
        exportLabel="导出利用率统计CSV"
        exportRows={() =>
          download(
            "利用率统计",
            ["统计区间", ...columns.slice(1).map((column) => `${column}(%)`)],
            rows.map((row) => [
              row.period,
              row.district_pct,
              row.operator_pct,
              row.station_pct,
            ]),
          )
        }
      />
    </Report>
  );
}

function useEnergy(
  start: string,
  end: string,
  dimension: "district" | "station",
  granularity: "day" | Period,
) {
  return useReport(
    useCallback(
      (signal: AbortSignal) =>
        typedApi.GET("/api/v1/statistics", {
          params: {
            query: { start_date: start, end_date: end, dimension, granularity },
          },
          signal,
          cache: "no-store",
        }),
      [start, end, dimension, granularity],
    ),
    "电量统计读取失败",
  );
}

function EnergyRanking() {
  const initial = {
    dimension: "district" as "district" | "station",
    start: monthStart(),
    end: today(),
  };
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial);
  const { data, error, busy } = useEnergy(
    query.start,
    query.end,
    query.dimension,
    "day",
  );
  const ranking =
    query.dimension === "district" ? data?.dimension_ranking : data?.ranking;
  const rows = [...(ranking ?? [])]
    .sort((a, b) => Number(b.kwh ?? -1) - Number(a.kwh ?? -1))
    .map((row, index) => ({
      ...row,
      rank: row.kwh == null ? null : index + 1,
    }));
  return (
    <Report title="充电量统计">
      <ReportFilters
        busy={busy}
        searchLabel="查询统计"
        resetLabel="重置筛选"
        onSearch={() => setQuery({ ...draft })}
        onReset={() => {
          setDraft(initial);
          setQuery(initial);
        }}
      >
        <label className="statistics-dimension">
          维度
          <select
            aria-label="统计排名维度"
            value={draft.dimension}
            onChange={(event) =>
              setDraft({
                ...draft,
                dimension: event.target.value as typeof draft.dimension,
              })
            }
          >
            <option value="district">区域</option>
            <option value="station">场站</option>
          </select>
        </label>
        <DateRangeField
          start={draft.start}
          end={draft.end}
          onChange={(range) => setDraft({ ...draft, ...range })}
        />
      </ReportFilters>
      <ReportResults
        title="充电量排名"
        columns={["统计维度", "充电量（度）", "排名"]}
        error={error}
        busy={busy}
        queryKey={query}
        note={
          data && (
            <>
              区间累计充电量 {num(data.total_kwh)}
              {data.total_kwh == null ? "" : " 度"}
            </>
          )
        }
        rows={rows.map((row, index) => ({
          key: `${row.name}-${index}`,
          cells: [row.name, num(row.kwh), row.rank ?? "—"],
        }))}
        exportLabel="导出电量排名CSV"
        exportRows={() =>
          download(
            "充电量统计",
            ["统计维度", "充电量(度)", "排名"],
            rows.map((row) => [row.name, row.kwh, row.rank]),
          )
        }
      />
    </Report>
  );
}

function shiftYear(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  const monthEnd = new Date(Date.UTC(year - 1, month, 0)).getUTCDate();
  return `${year - 1}-${date.slice(5, 8)}${String(Math.min(day, monthEnd)).padStart(2, "0")}`;
}

function change(now: number | null, before: number | null | undefined) {
  if (now == null || before == null || before === 0) return null;
  return ((now - before) * 100) / before;
}

function PowerAnalysis() {
  const initial = {
    granularity: "month" as Period,
    start: yearAgo(),
    end: today(),
  };
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial);
  const [chart, setChart] = useState<"energy" | "comparison">("energy");
  const current = useEnergy(
    query.start,
    query.end,
    "station",
    query.granularity,
  );
  const lastYear = useEnergy(
    shiftYear(query.start),
    shiftYear(query.end),
    "station",
    query.granularity,
  );
  const { data, error } = current;
  const timeline = data?.timeline ?? [];
  const numeric = (value: string | null) =>
    value == null ? null : Number(value);
  const earlier = new Map(
    (lastYear.data?.timeline ?? []).map((row) => [
      `${Number(row.period.slice(0, 4)) + 1}${row.period.slice(4)}`,
      numeric(row.kwh),
    ]),
  );
  const computed = timeline.map((row, index) => {
    const energy = numeric(row.kwh);
    return {
      period: row.period,
      kwh: row.kwh,
      energy,
      mom: change(energy, index > 0 ? numeric(timeline[index - 1].kwh) : null),
      yoy: change(energy, earlier.get(row.period)),
    };
  });
  const rows = [...computed].reverse();
  const busy = current.busy || lastYear.busy;
  return (
    <Report title="用电分析">
      <ReportFilters
        busy={busy}
        searchLabel="查询统计"
        resetLabel="重置筛选"
        onSearch={() => setQuery({ ...draft })}
        onReset={() => {
          setDraft(initial);
          setQuery(initial);
        }}
      >
        <PeriodField
          value={draft.granularity}
          onChange={(granularity) => setDraft({ ...draft, granularity })}
        />
        <DateRangeField
          start={draft.start}
          end={draft.end}
          onChange={(range) => setDraft({ ...draft, ...range })}
        />
      </ReportFilters>
      <ReportResults
        title="用电统计结果"
        columns={["区间", "充电量（度）", "电量环比", "电量同比"]}
        error={error}
        busy={busy}
        queryKey={query}
        note={
          <>
            环比对比上一周期，同比对比上年同期。当前周期按已观测电量计算。
            {lastYear.error && " 上年同期数据读取失败，同比暂不可用。"}
          </>
        }
        chart={
          data && (
            <div className="statistics-trend">
              <div className="statistics-trend-heading">
                <h4>用电趋势（{chart === "energy" ? "度" : "%"}）</h4>
                <div
                  className="statistics-chart-switch"
                  role="group"
                  aria-label="趋势指标"
                >
                  <button
                    type="button"
                    className="outline"
                    aria-pressed={chart === "energy"}
                    onClick={() => setChart("energy")}
                  >
                    充电量
                  </button>
                  <button
                    type="button"
                    className="outline"
                    aria-pressed={chart === "comparison"}
                    onClick={() => setChart("comparison")}
                  >
                    环比与同比
                  </button>
                </div>
              </div>
              <LineChart
                key={chart}
                label={
                  chart === "energy"
                    ? "充电量走势（度）"
                    : "充电量环比与同比走势（%）"
                }
                labels={computed.map((row) => row.period)}
                series={
                  chart === "energy"
                    ? [
                        {
                          name: "充电量",
                          values: computed.map((row) => row.energy),
                        },
                      ]
                    : [
                        {
                          name: "电量环比",
                          values: computed.map((row) => row.mom),
                        },
                        {
                          name: "电量同比",
                          values: computed.map((row) => row.yoy),
                        },
                      ]
                }
                unit={chart === "energy" ? "度" : "%"}
              />
            </div>
          )
        }
        rows={rows.map((row) => ({
          key: row.period,
          cells: [
            row.period,
            num(row.kwh),
            pct(row.mom?.toFixed(2)),
            pct(row.yoy?.toFixed(2)),
          ],
        }))}
        exportLabel="导出周期分析CSV"
        exportRows={() =>
          download(
            "用电分析",
            ["区间", "充电量(度)", "电量环比(%)", "电量同比(%)"],
            rows.map((row) => [
              row.period,
              row.kwh,
              row.mom?.toFixed(2) ?? null,
              row.yoy?.toFixed(2) ?? null,
            ]),
          )
        }
      />
    </Report>
  );
}

export function PrototypeStatistics({ view }: { view: string }) {
  if (view === "district" || view === "operator")
    return <Construction key={view} dimension={view} />;
  if (view === "utilization") return <Utilization />;
  if (view === "power") return <PowerAnalysis />;
  return <EnergyRanking />;
}

export function HourlyStatistics() {
  const initial = { start: monthStart(), end: today(), ...allLocations };
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial);
  const { data, error, busy } = useReport(
    useCallback(
      (signal: AbortSignal) =>
        typedApi.GET("/api/v1/statistics/hourly", {
          params: {
            query: {
              start_date: query.start,
              end_date: query.end,
              ...locationQuery(query),
            },
          },
          signal,
          cache: "no-store",
        }),
      [query],
    ),
    "充电时段读取失败",
  );
  const rows = data?.rows ?? [];
  const hourRange = (hour: number) =>
    `${String(hour).padStart(2, "0")}:00–${String(hour + 1).padStart(2, "0")}:00`;
  return (
    <Report title="充电时段分布">
      <ReportFilters
        busy={busy}
        searchLabel="查询充电时段"
        resetLabel="重置筛选"
        onSearch={() => setQuery({ ...draft })}
        onReset={() => {
          setDraft(initial);
          setQuery(initial);
        }}
      >
        <DateRangeField
          label="时段"
          start={draft.start}
          end={draft.end}
          onChange={(range) => setDraft({ ...draft, ...range })}
        />
        <LocationFields
          label="时段"
          value={draft}
          onChange={(location) => setDraft({ ...draft, ...location })}
        />
      </ReportFilters>
      <ReportResults
        title="全天充电时段分布"
        columns={["时段", "充电量（度）", "充电次数"]}
        error={error}
        busy={busy}
        note="按已完成订单的开始时间（北京时间）归入时段。"
        rows={rows.map((row) => ({
          key: String(row.hour),
          cells: [hourRange(row.hour), num(row.kwh), row.orders],
        }))}
        exportLabel="导出当前时段查询"
        exportRows={() =>
          download(
            "充电时段统计",
            ["时段", "充电量(度)", "充电次数"],
            rows.map((row) => [hourRange(row.hour), row.kwh, row.orders]),
          )
        }
      />
    </Report>
  );
}
