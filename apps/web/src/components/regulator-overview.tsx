"use client";

import { useEffect, useState } from "react";
import { BadgeCheck, ClipboardCheck, Megaphone, ReceiptText } from "lucide-react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability } from "./permissions";
import { usePageRefresh } from "./page-refresh";
import { LineChart } from "./line-chart";
import { QueryBar } from "./list-kit";

type Report = ApiSchemas["OperationsDashboard"];
type Summary = ApiSchemas["DashboardSummary"];

const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
const emptyFilters = {
  district: "",
  operator_id: "",
  equipment_type: "" as "" | "charging" | "swapping",
  min_power: "",
  max_power: "",
  status: "" as "" | "pending" | "access_approved" | "accepted" | "operating" | "decommissioned",
};
type Filters = typeof emptyFilters;
const monthLabel = (iso: string) => `${Number(iso.slice(5, 7))}月`;
const count = (value: number | null | undefined) => (value == null ? "—" : value.toLocaleString("zh-CN"));
const kw = (value: string | null | undefined) =>
  value == null ? "—" : Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
const statusCount = (report: Report | null, key: string) =>
  report ? (report.statuses.find((s) => s.key === key)?.count ?? 0) : null;
/** Monthly kWh across sources, for the chart only (figures stay Decimal on the server). */
function monthlyEnergy(report: Report | null) {
  const streams = report?.energy_trend ?? [];
  const months = streams[0]?.months.map((m) => m.month) ?? [];
  return {
    labels: months.map(monthLabel),
    values: months.map((_, i) => {
      const known = streams.map((s) => s.months[i]?.kwh).filter((v): v is string => v != null);
      return known.length ? known.reduce((sum, v) => sum + Number(v), 0) : null;
    }),
  };
}

function load(filters: Filters, signal: AbortSignal) {
  return typedApi.GET("/api/v1/dashboard/operations", {
    params: {
      query: {
        period: "month",
        period_date: today(),
        district: filters.district || undefined,
        operator_id: filters.operator_id ? Number(filters.operator_id) : undefined,
        status: filters.status || undefined,
        equipment_type: filters.equipment_type || undefined,
        min_power: filters.min_power || undefined,
        max_power: filters.max_power || undefined,
      },
    },
    signal,
    cache: "no-store",
  });
}

/** Prototype 4lQnzdwoZ 运营总览: one-screen regulator dashboard. */
export function RegulatorOverview({
  summary,
  onOpen,
}: {
  summary: Summary;
  onOpen: (target: string, view: string) => void;
}) {
  const revision = usePageRefresh();
  const canReview = useCapability("ratings.review");
  const canPublish = useCapability("ratings.publish");
  const [overall, setOverall] = useState<Report | null>(null);
  const [filtered, setFiltered] = useState<Report | null>(null);
  const [draft, setDraft] = useState(emptyFilters);
  const [applied, setApplied] = useState(emptyFilters);
  const [districts, setDistricts] = useState<string[]>([]);
  const [operators, setOperators] = useState<ApiSchemas["OperatorItem"][]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const init = { cache: "no-store" as const, signal: controller.signal };
    Promise.all([
      typedApi.GET("/api/v1/map/options", init),
      typedApi.GET("/api/v1/operators", init),
      load(emptyFilters, controller.signal),
    ])
      .then(([area, companies, report]) => {
        if (controller.signal.aborted) return;
        setDistricts(area.data?.districts ?? []);
        setOperators(companies.data?.items ?? []);
        if (!report.data) throw new Error(apiError(report.error, "运营总览读取失败"));
        setOverall(report.data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "运营总览读取失败");
      });
    return () => controller.abort();
  }, [revision]);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    load(applied, controller.signal)
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "设备与运营数据读取失败"));
        setFiltered(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [applied, revision]);

  const types = (key: string) =>
    overall ? (overall.station_types.find((s) => s.key === key)?.count ?? 0) : null;
  const approval = overall?.approval_trend ?? null;
  const energy = monthlyEnergy(overall);
  const operation = monthlyEnergy(filtered);
  const connectors = filtered?.connector_states ?? {};
  return (
    <div className="regulator-overview">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <section className="panel overview-card" aria-label="接入数据">
        <h2>接入数据</h2>
        <div className="overview-tiles five">
          {[
            ["充电站（个）", count(types("charging"))],
            ["充电桩总功率（kW）", kw(overall?.charging_equipment_power_kw)],
            ["换电站（个）", count(types("swapping"))],
            ["电池柜（个）", null],
            ["电池包（个）", null],
          ].map(([name, value]) => (
            <article key={name}>
              <span>{name}</span>
              {value === null ? <span className="source-unconnected">未接入</span> : <strong>{value}</strong>}
            </article>
          ))}
        </div>
      </section>
      <div className="overview-row">
        <section className="panel overview-card" aria-label="待处理事项">
          <h2>待处理事项</h2>
          <div className="overview-pending">
            {(
              [
                ["接入审核", summary.applications_pending, "接入管理", "queue", ClipboardCheck],
                ["补贴申报", summary.subsidies_pending, "补贴申请记录", "claims.pending", ReceiptText],
                ...(canReview ? [["星级申报", summary.rating_pending, "企业申报管理", "applications.pending", BadgeCheck]] as const : []),
                ...(canPublish ? [["待公示", summary.rating_reviewed, "待公示申报", "applications.publication", Megaphone]] as const : []),
              ] as const
            ).map(([name, value, target, view, Icon], index, items) => (
              <button
                key={name}
                type="button"
                className={index === 0 && items.length === 3 ? "overview-pending-item wide" : "overview-pending-item"}
                aria-label={`${name} ${value ?? 0}`}
                onClick={() => onOpen(target, view)}
              >
                <span>{name}</span>
                <strong>{value ?? "—"}</strong>
                <Icon aria-hidden size={30} />
              </button>
            ))}
          </div>
        </section>
        <section className="panel overview-card" aria-label="接入平台通过率">
          <h2>接入平台通过率</h2>
          {approval ? (
            <LineChart
              label="接入平台通过率（%）"
              labels={approval.map((m) => monthLabel(m.month))}
              series={[{ name: "通过率", values: approval.map((m) => (m.rate_pct == null ? null : Number(m.rate_pct))) }]}
              unit="%"
              max={100}
            />
          ) : (
            <p className="empty">暂无查看接入审核的权限</p>
          )}
          <p className="overview-note">当月通过数 ÷（通过数 + 驳回数），按北京时间审核日期归月。</p>
        </section>
      </div>
      <div className="overview-row">
        <section className="panel overview-card" aria-label="场站接入状态">
          <h2>场站接入状态</h2>
          <div className="overview-tiles grid2">
            {[
              ["待审核", overall?.approvals ? overall.approvals.submitted : null],
              ["投运中", statusCount(overall, "operating")],
              ["离线", overall ? overall.offline_stations : null],
              ["已核销", statusCount(overall, "decommissioned")],
            ].map(([name, value]) => (
              <article key={name as string} className="tile-center">
                <strong>{count(value as number | null)}</strong>
                <span>{name}</span>
              </article>
            ))}
          </div>
        </section>
        <section className="panel overview-card" aria-label="充电量数据">
          <h2>充电量数据</h2>
          <LineChart label="近12个月充电量（度）" labels={energy.labels} series={[{ name: "充电量", values: energy.values }]} unit="度" />
        </section>
      </div>
      <section className="panel overview-card overview-filters" aria-label="多维度数据筛选">
        <QueryBar
          busy={busy}
          searchLabel="查询运营总览"
          resetLabel="重置总览筛选"
          onSearch={() => setApplied({ ...draft })}
          onReset={() => {
            setDraft(emptyFilters);
            setApplied(emptyFilters);
          }}
        >
          <label>
            归属地区
            <select
              aria-label="总览归属地区"
              value={draft.district}
              onChange={(e) => setDraft({ ...draft, district: e.target.value })}
            >
              <option value="">全部</option>
              {districts.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </label>
          <label>
            归属运营商
            <select
              aria-label="总览归属运营商"
              value={draft.operator_id}
              onChange={(e) => setDraft({ ...draft, operator_id: e.target.value })}
            >
              <option value="">全部</option>
              {operators.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            设备类型
            <select
              aria-label="总览设备类型"
              value={draft.equipment_type}
              onChange={(e) =>
                setDraft({ ...draft, equipment_type: e.target.value as Filters["equipment_type"] })
              }
            >
              <option value="">全部</option>
              <option value="charging">充电</option>
              <option value="swapping">换电</option>
            </select>
          </label>
          <div className="query-range">
            <span className="query-range-label">场站功率</span>
            <input
              aria-label="最小场站功率（kW）"
              type="number"
              min={0}
              value={draft.min_power}
              onChange={(e) => setDraft({ ...draft, min_power: e.target.value })}
            />
            <em>~</em>
            <input
              aria-label="最大场站功率（kW）"
              type="number"
              min={0}
              value={draft.max_power}
              onChange={(e) => setDraft({ ...draft, max_power: e.target.value })}
            />
          </div>
          <label>
            运营状态
            <select
              aria-label="总览运营状态"
              value={draft.status}
              onChange={(e) => setDraft({ ...draft, status: e.target.value as Filters["status"] })}
            >
              <option value="">全部</option>
              <option value="pending">待接入</option>
              <option value="access_approved">接入通过</option>
              <option value="accepted">验收通过</option>
              <option value="operating">运营中</option>
              <option value="decommissioned">已核销</option>
            </select>
          </label>
        </QueryBar>
      </section>
      <div className="overview-row three">
        <section className="panel overview-card" aria-label="充电设备">
          <h2>
            充电设备<b>{count(filtered?.connectors)}</b>
          </h2>
          <div className="overview-tiles grid2 compact">
            {[
              ["离线", connectors.offline],
              ["空闲", connectors.available],
              ["故障", connectors.fault],
              ["占用", connectors.occupied],
              ["停用", connectors.disabled],
              ["充电", connectors.charging],
            ].map(([name, value]) => (
              <article key={name as string} className="tile-center">
                <strong>{count(value as number | undefined)}</strong>
                <span>{name}</span>
              </article>
            ))}
          </div>
        </section>
        <section className="panel overview-card" aria-label="换电电池包">
          <h2>
            换电电池包<span className="source-unconnected">未接入</span>
          </h2>
          <p className="overview-note overview-swap-source" id="swap-pack-source">
            电池包总数和状态由运营商换电系统提供，当前接口未接入。
          </p>
          <div className="overview-tiles grid2 compact" aria-describedby="swap-pack-source">
            {["空闲可用", "充电中", "离线", "已换取", "待充电", "换电中"].map((name) => (
              <article key={name} className="tile-center">
                <strong>—</strong>
                <span>{name}</span>
              </article>
            ))}
          </div>
        </section>
        <section className="panel overview-card" aria-label="运营数据">
          <h2>运营数据</h2>
          <LineChart
            label="按筛选条件的近12个月充电量（度）"
            labels={operation.labels}
            series={[{ name: "充电量", values: operation.values }]}
            unit="度"
          />
          <p className="overview-note">
            换电单数 <span className="source-unconnected">未接入</span>
          </p>
        </section>
      </div>
    </div>
  );
}

const lifecycle: Record<string, string> = {
  pending: "待接入",
  access_approved: "接入通过",
  accepted: "验收通过",
  operating: "运营中",
  decommissioned: "已核销",
};

/** Prototype GjnWxLuD5 场站汇总: 接入数据, status shares and a year of charging energy. */
export function StationSummary() {
  const revision = usePageRefresh();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    load(emptyFilters, controller.signal)
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "场站汇总读取失败"));
        setReport(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "场站汇总读取失败");
      });
    return () => controller.abort();
  }, [revision]);
  const types = (key: string) =>
    report ? (report.station_types.find((s) => s.key === key)?.count ?? 0) : null;
  const energy = monthlyEnergy(report);
  return (
    <div className="regulator-overview station-overview-summary">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <section className="panel overview-card" aria-label="接入数据">
        <h2>接入数据</h2>
        <div className="overview-tiles five">
          {[
            ["充电站（个）", count(types("charging"))],
            ["充电桩总功率（kW）", kw(report?.charging_equipment_power_kw)],
            ["换电站（个）", count(types("swapping"))],
            ["电池柜（个）", null],
            ["电池包（个）", null],
          ].map(([name, value]) => (
            <article key={name}>
              <span>{name}</span>
              {value === null ? <span className="source-unconnected">未接入</span> : <strong>{value}</strong>}
            </article>
          ))}
        </div>
        <div className="overview-shares" aria-label="各状态场站数量及占比">
          <span>累计接入 {count(report?.current_stations)} 座</span>
          {(report?.statuses ?? []).map((s) => (
            <span key={s.key}>
              {lifecycle[s.key] ?? s.key}
              <b>{s.count}</b>
              {s.share_pct != null && <small>{Number(s.share_pct).toFixed(1)}%</small>}
            </span>
          ))}
        </div>
      </section>
      <section className="panel overview-card" aria-label="充电量数据">
        <h2>充电量数据</h2>
        <LineChart
          label="平台近一年充电量（度）"
          labels={energy.labels}
          series={[{ name: "充电量", values: energy.values }]}
          unit="度"
          height={260}
        />
      </section>
    </div>
  );
}
