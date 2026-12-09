"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useBusinessView } from "./business-view-context";
import { usePageRefresh } from "./page-refresh";
import { useCapability } from "./permissions";
import { MultiSelect, Pager, QueryBar, RowLink, TableToolbar } from "./list-kit";

type Row = ApiSchemas["StatisticRow"];
type Dimension = ApiSchemas["StatisticPage"]["dimension"];
type Operator = ApiSchemas["OperatorItem"];
type Period = "day" | "month" | "year";
type Range = { start: string; end: string };

const NOTE = "统计已审定及已登记发放的补贴申请，申请周期须完整落在所选时间内；电桩维度为星级系数前的汇算金额。";

function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
}
function lastDay(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
function rangeOf(period: Period, value: string): Range | null {
  if (period === "day") return /^\d{4}-\d{2}-\d{2}$/.test(value) ? { start: value, end: value } : null;
  if (period === "month") {
    if (!/^\d{4}-\d{2}$/.test(value)) return null;
    const [y, m] = value.split("-").map(Number);
    return { start: `${value}-01`, end: `${value}-${String(lastDay(y, m)).padStart(2, "0")}` };
  }
  return /^\d{4}$/.test(value) ? { start: `${value}-01-01`, end: `${value}-12-31` } : null;
}
function monthRange(): Range {
  return rangeOf("month", today().slice(0, 7))!;
}
const amount = (row: Row) => row.adjusted_amount ?? row.base_amount;

function query(range: Range, dimension: Dimension, extra: Record<string, string | number | undefined>) {
  return {
    start_date: range.start,
    end_date: range.end,
    dimension,
    status: "accepted" as const,
    ...extra,
  };
}
function exportUrl(range: Range, dimension: Dimension, extra: Record<string, string | number | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query(range, dimension, extra)))
    if (value !== undefined && value !== "") params.set(key, String(value));
  return `/api/v1/subsidy/statistics/export?${params}`;
}

function useOperators() {
  const [items, setItems] = useState<Operator[] | null>(null);
  const [error, setError] = useState("");
  const revision = usePageRefresh();
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    typedApi
      .GET("/api/v1/subsidy/statistics/operators", { cache: "no-store", signal: controller.signal })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "运营商列表读取失败"));
        setItems(data.items);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setError(error instanceof Error ? error.message : "运营商列表读取失败");
        }
      });
    return () => controller.abort();
  }, [revision]);
  return { items, error };
}

function usePage(
  request: { range: Range; dimension: Dimension; extra: Record<string, string | number | undefined> } | null,
  page: number,
  pageSize: number,
) {
  const [data, setData] = useState<ApiSchemas["StatisticPage"] | null>(null);
  const [loading, setLoading] = useState(Boolean(request));
  const [error, setError] = useState("");
  const revision = usePageRefresh();
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    typedApi
      .GET("/api/v1/subsidy/statistics", {
        params: {
          query: { ...query(request.range, request.dimension, request.extra), page, page_size: pageSize },
        },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "补贴统计读取失败"));
        setData(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "补贴统计读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [request, page, pageSize, revision]);
  return { data, loading, error };
}

function PeriodPicker({
  period,
  value,
  onChange,
}: {
  period: Period;
  value: string;
  onChange: (period: Period, value: string) => void;
}) {
  return (
    <div className="query-range">
      <span className="query-range-label">统计维度</span>
      <select
        aria-label="补贴统计周期"
        value={period}
        onChange={(e) => {
          const next = e.target.value as Period;
          const now = today();
          onChange(next, next === "day" ? now : next === "month" ? now.slice(0, 7) : now.slice(0, 4));
        }}
      >
        <option value="day">日</option>
        <option value="month">月</option>
        <option value="year">年</option>
      </select>
      {period === "year" ? (
        <input
          aria-label="补贴统计时间"
          type="number"
          min={2000}
          max={2100}
          value={value}
          onChange={(e) => onChange(period, e.target.value)}
        />
      ) : (
        <input
          aria-label="补贴统计时间"
          type={period === "day" ? "date" : "month"}
          value={value}
          onChange={(e) => onChange(period, e.target.value)}
        />
      )}
    </div>
  );
}

/** Prototype bOtGdDlAu (场站统计): one operator's stations or charging piles. */
function StationStatistics({
  operators,
  initial,
  onBack,
}: {
  operators: Operator[];
  initial: { operator: number; range: Range };
  onBack: () => void;
}) {
  const canExport = useCapability("subsidy.export");
  const [draft, setDraft] = useState({ ...initial.range, operator: String(initial.operator), dimension: "station" as Dimension });
  const [applied, setApplied] = useState(draft);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const request = useMemo(
    () => ({
      range: { start: applied.start, end: applied.end },
      dimension: applied.dimension,
      extra: { operator_id: Number(applied.operator) },
    }),
    [applied],
  );
  const { data, loading, error } = usePage(request, page, pageSize);
  const name = operators.find((item) => String(item.id) === applied.operator)?.name ?? "运营商";
  const piles = applied.dimension === "equipment";
  return (
    <section className="panel record-list subsidy-stat-view" aria-label="场站统计">
      <div className="panel-title">
        <h2>场站统计</h2>
        <div className="action-row view-heading-actions">
          <button type="button" className="outline" aria-label="返回运营商统计" onClick={onBack}>
            返回
          </button>
        </div>
      </div>
      <QueryBar
        busy={loading}
        collapseLabel="隐藏"
        searchLabel="查询场站统计"
        resetLabel="重置场站统计"
        onSearch={() => {
          setPage(1);
          setApplied({ ...draft });
        }}
        onReset={() => {
          const reset = { ...initial.range, operator: String(initial.operator), dimension: "station" as Dimension };
          setDraft(reset);
          setApplied(reset);
          setPage(1);
        }}
      >
        <label>
          运营商
          <select
            aria-label="场站统计运营商"
            value={draft.operator}
            onChange={(e) => setDraft({ ...draft, operator: e.target.value })}
          >
            {operators.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <div className="query-range" role="group" aria-label="时间区间">
          <span className="query-range-label">时间区间</span>
          <input
            type="date"
            required
            aria-label="场站统计开始日期"
            value={draft.start}
            max={draft.end}
            onChange={(e) => setDraft({ ...draft, start: e.target.value })}
          />
          <em aria-hidden="true">至</em>
          <input
            type="date"
            required
            aria-label="场站统计结束日期"
            value={draft.end}
            min={draft.start}
            onChange={(e) => setDraft({ ...draft, end: e.target.value })}
          />
        </div>
        <label>
          统计维度
          <select
            aria-label="场站统计维度"
            value={draft.dimension}
            onChange={(e) => setDraft({ ...draft, dimension: e.target.value as Dimension })}
          >
            <option value="station">场站</option>
            <option value="equipment">电桩</option>
          </select>
        </label>
      </QueryBar>
      <TableToolbar>
        {canExport && (
          <a
            className="outline export-link"
            href={exportUrl(request.range, request.dimension, request.extra)}
          >
            导出
          </a>
        )}
        <h3 className="subsidy-stat-owner">{name}</h3>
      </TableToolbar>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="table-wrap">
        <table className="fit-table" aria-label={piles ? "电桩补贴统计" : "场站补贴统计"}>
          <thead>
            <tr>
              {(piles
                ? ["电桩名称", "电桩编码", "电量汇总（度）", "补贴汇总（元）"]
                : ["场站名称", "场站编码", "电量汇总（度）", "补贴汇总（元）"]
              ).map((label) => (
                <th key={label} className={label.endsWith("）") ? "numeric-cell" : undefined}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data?.items.map((row) => (
              <tr key={`${row.station_id}-${row.equipment_id ?? 0}`}>
                <td>{piles ? row.equipment_name || "—" : row.station_name}</td>
                <td>{piles ? row.equipment_external_id : row.station_code}</td>
                <td className="numeric-cell">{row.eligible_kwh}</td>
                <td className="numeric-cell">{piles ? row.base_amount : amount(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {loading && !data && <p className="muted subsidy-stat-note" role="status">正在读取补贴统计…</p>}
        {!loading && !error && data?.items.length === 0 && (
          <p className="empty">所选时间内没有补贴记录</p>
        )}
      </div>
      <p className="muted subsidy-stat-note">{NOTE}</p>
      <Pager
        page={page}
        pageSize={pageSize}
        total={data?.total ?? 0}
        showTotal={data !== null}
        busy={loading}
        onPage={setPage}
        onPageSize={(size) => {
          setPageSize(size);
          setPage(1);
        }}
      />
    </section>
  );
}

/** Prototype 394U07opk (运营商统计): enters on the current month. */
function OperatorStatistics() {
  const canExport = useCapability("subsidy.export");
  const { items, error: operatorError } = useOperators();
  const operators = items ?? [];
  const [period, setPeriod] = useState<Period>("month");
  const [value, setValue] = useState(() => today().slice(0, 7));
  const [chosen, setChosen] = useState("");
  const [applied, setApplied] = useState({ range: monthRange(), operators: "" });
  const [problem, setProblem] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [drill, setDrill] = useState<{ operator: number; range: Range } | null>(null);
  const request = useMemo(
    () => ({
      range: applied.range,
      dimension: "operator" as Dimension,
      extra: { operator_ids: applied.operators || undefined },
    }),
    [applied],
  );
  const { data, loading, error } = usePage(request, page, pageSize);
  return (
    <>
      <section className="panel record-list subsidy-stat-view" aria-label="运营商统计" hidden={Boolean(drill)}>
        <div className="panel-title">
          <h2>运营商统计</h2>
        </div>
        <QueryBar
          busy={loading}
          collapseLabel="隐藏"
          searchLabel="查询运营商统计"
          resetLabel="重置运营商统计"
          onSearch={() => {
            const range = rangeOf(period, value);
            if (!range) return setProblem("请选择统计时间");
            setProblem("");
            setPage(1);
            setApplied({ range, operators: chosen });
          }}
          onReset={() => {
            setPeriod("month");
            setValue(today().slice(0, 7));
            setChosen("");
            setProblem("");
            setPage(1);
            setApplied({ range: monthRange(), operators: "" });
          }}
        >
          <PeriodPicker
            period={period}
            value={value}
            onChange={(nextPeriod, nextValue) => {
              setPeriod(nextPeriod);
              setValue(nextValue);
            }}
          />
          <MultiSelect
            label="运营商"
            ariaLabel="补贴统计运营商"
            options={operators.map((item) => [String(item.id), item.name] as const)}
            value={chosen}
            onChange={setChosen}
          />
        </QueryBar>
        <TableToolbar>
          {canExport && (
            <a className="outline export-link" href={exportUrl(request.range, "operator", request.extra)}>
              导出
            </a>
          )}
          <span className="table-toolbar-note">
            {applied.range.start} 至 {applied.range.end}
          </span>
        </TableToolbar>
        {(problem || error || operatorError) && (
          <p className="error" role="alert">
            {problem || error || operatorError}
          </p>
        )}
        <div className="table-wrap">
          <table className="fit-table" aria-label="运营商补贴统计">
            <thead>
              <tr>
                {["运营商", "统一社会信用代码", "电量汇总（度）", "补贴汇总（元）", "操作"].map((label) => (
                  <th key={label} className={label.endsWith("）") ? "numeric-cell" : undefined}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data?.items.map((row) => (
                <tr key={row.operator_id}>
                  <td>{row.operator_name}</td>
                  <td>{row.credit_code || "—"}</td>
                  <td className="numeric-cell">{row.eligible_kwh}</td>
                  <td className="numeric-cell">{amount(row)}</td>
                  <td>
                    <RowLink
                      label={`场站统计 ${row.operator_name}`}
                      onClick={() => setDrill({ operator: row.operator_id, range: applied.range })}
                    >
                      场站统计
                    </RowLink>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {loading && !data && <p className="muted subsidy-stat-note" role="status">正在读取补贴统计…</p>}
          {!loading && !error && data?.items.length === 0 && (
            <p className="empty">所选时间内没有补贴记录</p>
          )}
        </div>
        <p className="muted subsidy-stat-note">{NOTE}</p>
        <Pager
          page={page}
          pageSize={pageSize}
          total={data?.total ?? 0}
          showTotal={data !== null}
          busy={loading}
          onPage={setPage}
          onPageSize={(size) => {
            setPageSize(size);
            setPage(1);
          }}
        />
      </section>
      {drill && (
        <StationStatistics operators={operators} initial={drill} onBack={() => setDrill(null)} />
      )}
    </>
  );
}

/** Prototype CjzkIq2xP (补贴明细): dates down, stations or piles across, 「X 度 / Y 元」. */
function SubsidyDetailCross() {
  const canExport = useCapability("subsidy.export");
  const { items, error: operatorError } = useOperators();
  const revision = usePageRefresh();
  const [draft, setDraft] = useState({ ...monthRange(), operator: "", dimension: "station_day" as Dimension });
  const [applied, setApplied] = useState(draft);
  const [rows, setRows] = useState<Row[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || !items?.length) return;
    seeded.current = true;
    const first = String(items[0].id);
    setDraft((old) => ({ ...old, operator: first }));
    setApplied((old) => ({ ...old, operator: first }));
  }, [items]);
  useEffect(() => {
    if (!applied.operator) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    (async () => {
      const all: Row[] = [];
      for (let page = 1; page <= 20; page += 1) {
        const { data, error } = await typedApi.GET("/api/v1/subsidy/statistics", {
          params: {
            query: {
              ...query({ start: applied.start, end: applied.end }, applied.dimension, {
                operator_id: Number(applied.operator),
              }),
              page,
              page_size: 100,
            },
          },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!data) throw new Error(apiError(error, "补贴明细读取失败"));
        all.push(...data.items);
        if (page * 100 >= data.total) {
          setTruncated(false);
          return all;
        }
      }
      setTruncated(true);
      return all;
    })()
      .then((all) => {
        if (!controller.signal.aborted) setRows(all);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "补贴明细读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [applied, revision]);
  const piles = applied.dimension === "device_day";
  const columns = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of rows) {
      const key = piles ? `e${row.equipment_id}` : `s${row.station_id}`;
      if (!seen.has(key))
        seen.set(
          key,
          piles ? `${row.equipment_name || row.equipment_external_id}（${row.station_name}）` : row.station_name ?? "—",
        );
    }
    return [...seen.entries()];
  }, [rows, piles]);
  const days = useMemo(() => [...new Set(rows.map((row) => row.day ?? ""))].sort(), [rows]);
  const cells = useMemo(() => {
    const map = new Map<string, Row>();
    for (const row of rows) map.set(`${row.day}|${piles ? `e${row.equipment_id}` : `s${row.station_id}`}`, row);
    return map;
  }, [rows, piles]);
  const operators = items ?? [];
  const pending = !operatorError && (items === null || (operators.length > 0 && loading));
  const extra = { operator_id: applied.operator ? Number(applied.operator) : undefined };
  return (
    <section className="panel record-list subsidy-stat-view" aria-label="补贴明细">
      <div className="panel-title">
        <h2>补贴明细</h2>
      </div>
      <QueryBar
        busy={pending}
        collapseLabel="隐藏"
        searchLabel="查询补贴明细"
        resetLabel="重置补贴明细"
        onSearch={() => setApplied({ ...draft })}
        onReset={() => {
          const reset = {
            ...monthRange(),
            operator: operators[0] ? String(operators[0].id) : "",
            dimension: "station_day" as Dimension,
          };
          setDraft(reset);
          setApplied(reset);
        }}
      >
        <label>
          运营商
          <select
            aria-label="补贴明细运营商"
            value={draft.operator}
            onChange={(e) => setDraft({ ...draft, operator: e.target.value })}
          >
            {operators.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <div className="query-range" role="group" aria-label="时间区间">
          <span className="query-range-label">时间区间</span>
          <input
            type="date"
            required
            aria-label="补贴明细开始日期"
            value={draft.start}
            max={draft.end}
            onChange={(e) => setDraft({ ...draft, start: e.target.value })}
          />
          <em aria-hidden="true">至</em>
          <input
            type="date"
            required
            aria-label="补贴明细结束日期"
            value={draft.end}
            min={draft.start}
            onChange={(e) => setDraft({ ...draft, end: e.target.value })}
          />
        </div>
        <label>
          统计维度
          <select
            aria-label="补贴明细维度"
            value={draft.dimension}
            onChange={(e) => setDraft({ ...draft, dimension: e.target.value as Dimension })}
          >
            <option value="station_day">场站</option>
            <option value="device_day">电桩</option>
          </select>
        </label>
      </QueryBar>
      <TableToolbar>
        {canExport && applied.operator && (
          <a
            className="outline export-link"
            href={exportUrl({ start: applied.start, end: applied.end }, applied.dimension, extra)}
          >
            导出
          </a>
        )}
      </TableToolbar>
      {(error || operatorError) && (
        <p className="error" role="alert">
          {error || operatorError}
        </p>
      )}
      {truncated && <p className="notice">明细超过 2000 条，仅显示前 2000 条，请缩小时间区间。</p>}
      <div className="table-wrap subsidy-cross" role="region" aria-label="补贴明细表，可横向滚动" tabIndex={0}>
        <table aria-label={piles ? "电桩补贴明细" : "场站补贴明细"}>
          <thead>
            <tr>
              <th>日期</th>
              {columns.map(([key, label]) => (
                <th key={key}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {days.map((day) => (
              <tr key={day}>
                <th scope="row">{day}</th>
                {columns.map(([key]) => {
                  const cell = cells.get(`${day}|${key}`);
                  return (
                    <td key={key} className="numeric-cell">
                      {cell ? (
                        <>
                          <span>{cell.eligible_kwh} 度</span>
                          <strong>{cell.base_amount} 元</strong>
                        </>
                      ) : "—"}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {pending && !rows.length && <p className="muted subsidy-stat-note" role="status">正在读取补贴明细…</p>}
        {!pending && !error && !operatorError && !rows.length && (
          <p className="empty">{operators.length ? "所选时间内没有设备补贴明细" : "暂无可查询的运营商"}</p>
        )}
      </div>
      <p className="muted subsidy-stat-note">
        明细取设备日核算（星级系数前金额）；站级历史申请没有按日明细，不在此表展示。
      </p>
    </section>
  );
}

/** Regulator 补贴统计 entries: 运营商统计 (with 场站统计) and 补贴明细. */
export function RegulatorSubsidyStatistics() {
  const [routeView] = useBusinessView("statistics");
  return routeView === "statistics.detail" ? <SubsidyDetailCross /> : <OperatorStatistics />;
}
