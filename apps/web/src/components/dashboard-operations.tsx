"use client";
import { useEffect, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
type Report = ApiSchemas["OperationsDashboard"];
const lifecycle = {
  pending: "待接入",
  access_approved: "接入通过",
  accepted: "验收通过",
  operating: "运营中",
  decommissioned: "已核销",
};
const statuses: Record<string, string> = lifecycle;
const kinds: Record<string, string> = {
  charging: "充电站",
  swapping: "换电站",
  mixed: "充换电混合",
  unknown: "类型未提供",
};
const equipmentKinds = [
  ["ac", "交流"],
  ["dc", "直流"],
  ["ac_dc", "交直流"],
  ["wireless", "无线"],
  ["ordered", "有序"],
  ["v2g", "V2G"],
  ["other", "其他"],
  ["unknown", "类型未提供"],
] as const;
const noLabels: Record<string, string> = {};
const number = (value: string | null) =>
  value == null
    ? "暂无观测"
    : value.includes(".")
      ? value.replace(/0+$/, "").replace(/\.$/, "")
      : value;
function initial() {
  return {
    period: "day" as Report["period"],
    district: "",
    operator_id: "",
    status: "" as "" | keyof typeof lifecycle,
    equipment_type: "" as "" | "swapping" | (typeof equipmentKinds)[number][0],
    min_power: "",
    max_power: "",
    period_date: new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date()),
  };
}
export function DashboardOperations({
  variant = "operations",
  regulatoryOverview = false,
}: {
  variant?: "operations" | "stations";
  regulatoryOverview?: boolean;
}) {
  const [draft, setDraft] = useState(initial),
    [query, setQuery] = useState(initial),
    [data, setData] = useState<Report | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [districts, setDistricts] = useState<string[]>([]);
  const [operators, setOperators] = useState<ApiSchemas["OperatorItem"][]>([]);
  const [optionsError, setOptionsError] = useState("");
  const showDaily = regulatoryOverview && query.period === "day";
  const revision = usePageRefresh();
  useEffect(() => {
    if (!regulatoryOverview) return;
    const controller = new AbortController();
    const init = { cache: "no-store" as const, signal: controller.signal };
    Promise.all([
      typedApi.GET("/api/v1/map/options", init),
      typedApi.GET("/api/v1/operators", init),
    ])
      .then(([area, companies]) => {
        if (controller.signal.aborted) return;
        if (area.data && companies.data) {
          setDistricts(area.data.districts);
          setOperators(companies.data.items);
          setOptionsError("");
        } else {
          setOptionsError("地区或运营商选项未能加载");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setOptionsError("地区或运营商选项未能加载");
      });
    return () => controller.abort();
  }, [regulatoryOverview, revision]);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    setData(null);
    typedApi
      .GET("/api/v1/dashboard/operations", {
        params: {
          query: {
            period: query.period,
            period_date: query.period_date,
            include_daily_trend: showDaily || undefined,
            district: query.district || undefined,
            operator_id: query.operator_id
              ? Number(query.operator_id)
              : undefined,
            status: query.status || undefined,
            equipment_type:
              query.equipment_type && query.equipment_type !== "unknown"
                ? query.equipment_type
                : undefined,
            min_power: query.min_power || undefined,
            max_power: query.max_power || undefined,
          },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "运营总览读取失败"));
        setData(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "运营总览读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [query, revision, showDaily]);
  return (
    <section
      className={`panel operations-dashboard ${variant === "stations" ? "station-summary" : ""}`}
      aria-label={variant === "stations" ? "场站统计汇总" : "运营周期总览"}
    >
      <div className="panel-title">
        <div>
          <h2>
            {variant === "stations" ? "场站接入与充电数据汇总" : "运营数据概览"}
          </h2>
          <p>当前场站分布与独立来源的周期观测</p>
        </div>
      </div>
      <form
        className={
          regulatoryOverview
            ? "operations-period operations-overview-filters"
            : "operations-period"
        }
        onSubmit={(e) => {
          e.preventDefault();
          setQuery({ ...draft });
        }}
      >
        {regulatoryOverview && (
          <>
            <label>
              归属地区
              <select
                aria-label="总览归属地区"
                value={draft.district}
                onChange={(e) =>
                  setDraft({ ...draft, district: e.target.value })
                }
              >
                <option value="">全部授权地区</option>
                {districts.map((district) => (
                  <option key={district}>{district}</option>
                ))}
              </select>
            </label>
            <label>
              归属运营商
              <select
                aria-label="总览归属运营商"
                value={draft.operator_id}
                onChange={(e) =>
                  setDraft({ ...draft, operator_id: e.target.value })
                }
              >
                <option value="">全部授权运营商</option>
                {operators.map((operator) => (
                  <option key={operator.id} value={operator.id}>
                    {operator.name}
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
                  setDraft({
                    ...draft,
                    equipment_type: e.target
                      .value as typeof draft.equipment_type,
                  })
                }
              >
                <option value="">全部设备</option>
                {equipmentKinds
                  .filter(([id]) => id !== "unknown")
                  .map(([id, text]) => (
                    <option key={id} value={id}>
                      {text}
                    </option>
                  ))}
                <option value="swapping">换电</option>
              </select>
            </label>
            <label>
              运营状态
              <select
                aria-label="总览运营状态"
                value={draft.status}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    status: e.target.value as typeof draft.status,
                  })
                }
              >
                <option value="">全部状态</option>
                {Object.entries(statuses).map(([id, text]) => (
                  <option key={id} value={id}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
            <label>
              最小场站功率（kW）
              <input
                type="number"
                min={0}
                step="0.01"
                value={draft.min_power}
                onChange={(e) =>
                  setDraft({ ...draft, min_power: e.target.value })
                }
              />
            </label>
            <label>
              最大场站功率（kW）
              <input
                type="number"
                min={draft.min_power || 0}
                step="0.01"
                value={draft.max_power}
                onChange={(e) =>
                  setDraft({ ...draft, max_power: e.target.value })
                }
              />
            </label>
          </>
        )}
        <label>
          观测周期
          <select
            aria-label="总览观测周期"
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
        </label>
        <label>
          周期内日期（北京）
          <input
            aria-label="总览周期日期"
            type="date"
            min="1900-01-01"
            max="9998-12-31"
            required
            value={draft.period_date}
            onChange={(e) =>
              setDraft({ ...draft, period_date: e.target.value })
            }
          />
        </label>
        <button className="primary" disabled={busy}>
          {variant === "stations" ? "查询场站汇总" : "查询运营总览"}
        </button>
        {regulatoryOverview && (
          <button
            className="outline"
            type="button"
            onClick={() => {
              const defaults = initial();
              setDraft(defaults);
              setQuery(defaults);
            }}
          >
            重置总览筛选
          </button>
        )}
      </form>
      {optionsError && (
        <p className="error application-list-note" role="alert">
          {optionsError}
        </p>
      )}
      {error && (
        <p className="error application-list-note" role="alert">
          {error}
        </p>
      )}
      {busy && (
        <p className="empty" role="status">
          正在读取运营总览…
        </p>
      )}
      {data && (
        <>
          {variant === "stations" || regulatoryOverview ? (
            <div className="operations-stock station-summary-stock">
              {[
                [
                  "充电站",
                  data.station_types.find((item) => item.key === "charging")
                    ?.count ?? 0,
                  "个",
                ],
                ["充电桩总功率", data.charging_equipment_power_kw ?? "—", "kW"],
                [
                  "换电站",
                  data.station_types.find((item) => item.key === "swapping")
                    ?.count ?? 0,
                  "个",
                ],
                ["电池柜", "—", "个"],
                ["电池包", "—", "个"],
              ].map(([label, value, unit]) => (
                <article key={label} aria-label={String(label)}>
                  <span>{label}</span>
                  <strong>
                    {value}
                    <small>{unit}</small>
                  </strong>
                </article>
              ))}
            </div>
          ) : (
            <div className="operations-stock">
              <article>
                <span>当前台账场站</span>
                <strong>
                  {data.current_stations}
                  <small>站</small>
                </strong>
              </article>
              <article>
                <span>当前设备记录</span>
                <strong>
                  {data.current_equipment}
                  <small>台</small>
                </strong>
                <p className="muted">
                  台账额定功率 {number(data.current_equipment_power_kw)} kW
                </p>
                {data.current_equipment > 0 && (
                  <ul
                    className="operations-equipment-types"
                    aria-label="台账设备类型"
                  >
                    {equipmentKinds.map(([key, label]) => {
                      const count = data.equipment_types[key];
                      return count ? (
                        <li key={key}>
                          {label} {count}台
                        </li>
                      ) : null;
                    })}
                  </ul>
                )}
              </article>
              <article>
                <span>有场站的运营商</span>
                <strong>
                  {data.operators_with_stations}
                  <small>家</small>
                </strong>
              </article>
              {data.approved_company_records != null && (
                <article>
                  <span>有审核通过记录的企业</span>
                  <strong>
                    {data.approved_company_records}
                    <small>家</small>
                  </strong>
                </article>
              )}
            </div>
          )}
          {(variant === "stations" || regulatoryOverview) && (
            <p className="station-summary-notice">
              充电桩功率取充电站设备额定功率。混合场站在下方单列。电池柜和电池包待接入来源。
            </p>
          )}
          <div className="operations-distributions">
            {(
              [
                ["场站业务状态", data.statuses, statuses],
                ["场站类型", data.station_types, kinds],
                ["当前区域分布", data.districts, noLabels],
              ] as const
            ).map(([title, groups, labels]) => (
              <article key={title} aria-label={title}>
                <h3>{title}</h3>
                {groups.length ? (
                  groups.map((group) => (
                    <div
                      className="operations-distribution-row"
                      key={group.key}
                    >
                      <span>
                        {(labels[group.key] ?? group.key) || "未标区域"}
                      </span>
                      <strong>
                        {group.count}站 · {group.share_pct ?? "暂无占比"}
                        {group.share_pct == null ? "" : "%"}
                      </strong>
                    </div>
                  ))
                ) : (
                  <p className="muted">当前授权范围暂无场站</p>
                )}
              </article>
            ))}
          </div>
          <div className="runtime-applied">
            <strong>
              观测区间：{data.start_date} 至 {data.end_date}（北京）
            </strong>
            <p>订单按开始时间，日电量按业务日；来源分别显示。</p>
          </div>
          {variant !== "stations" && data.orders !== null && (
            <section
              className="operations-observations"
              aria-label="总览订单观测"
            >
              <h3>充电订单观测</h3>
              <div className="operations-source-grid">
                {data.orders.map((stream) => (
                  <article
                    key={JSON.stringify([stream.source, stream.is_demo])}
                  >
                    <h4>
                      {stream.source} · {stream.is_demo ? "演示" : "源报"}
                    </h4>
                    <strong>
                      已完成 {stream.completed_orders} / 观测{" "}
                      {stream.observed_orders} 单
                    </strong>
                    <p>已知完成电量 {number(stream.kwh.value)} kWh</p>
                    <p>已知源报时长 {number(stream.duration_hours)} 小时</p>
                    <p>已知源报消费 {number(stream.amount.value)} 元</p>
                    <small>
                      完成订单缺失：电量 {stream.kwh.missing_orders} / 时长{" "}
                      {stream.duration_seconds.missing_orders} / 消费{" "}
                      {stream.amount.missing_orders}
                    </small>
                  </article>
                ))}
                {!data.orders.length && (
                  <p className="muted">
                    所选周期暂无来源订单，不推断业务量为零。
                  </p>
                )}
              </div>
            </section>
          )}
          {variant !== "stations" && data.energy !== null && (
            <section
              className="operations-observations"
              aria-label="总览日能量观测"
            >
              <h3>独立日电量观测</h3>
              <div className="operations-source-grid">
                {data.energy.map((stream) => (
                  <article key={stream.source}>
                    <h4>{stream.source}</h4>
                    <strong>{number(stream.kwh)} kWh</strong>
                    <p>
                      {stream.records} 条源记录 · 覆盖{" "}
                      {stream.observed_station_days} 个站日
                    </p>
                    <small>
                      同站日额外记录 {stream.duplicate_station_days}{" "}
                      条；不代表完整历史覆盖。
                    </small>
                  </article>
                ))}
                {!data.energy.length && (
                  <p className="muted">
                    所选周期暂无日电量观测，不由订单电量补造。
                  </p>
                )}
              </div>
            </section>
          )}
          {variant !== "stations" && data.approvals && (
            <section className="operations-approvals">
              <h3>接入申请当前状态</h3>
              <p>
                通过 {data.approvals.approved} · 驳回 {data.approvals.rejected}{" "}
                · 待审核 {data.approvals.submitted} · 其他{" "}
                {data.approvals.other}
              </p>
              <strong>正式审核通过率：待确认</strong>
              <small>{data.approvals.notice}</small>
            </section>
          )}
          {data.daily_energy_trend != null && (
            <section
              className="operations-observations operations-energy-trends"
              aria-label="日充电趋势"
            >
              <h3>日充电趋势</h3>
              <p className="muted">截至所选日期最近 30 日，按来源显示。</p>
              {data.daily_energy_trend.map((stream) => {
                const max = Math.max(
                  1,
                  ...stream.days.map((day) => Number(day.kwh ?? 0)),
                );
                return (
                  <article
                    className="operations-trend operations-trend-daily"
                    key={stream.source}
                  >
                    <h4>{stream.source}</h4>
                    <ol>
                      {stream.days.map((day) => (
                        <li
                          key={day.day}
                          title={`${day.day} · ${number(day.kwh)} kWh`}
                        >
                          <div className="operations-trend-track">
                            <span
                              data-observed={day.kwh !== null}
                              style={{
                                height:
                                  day.kwh === null
                                    ? "14px"
                                    : `${Math.max(2, (Number(day.kwh) / max) * 100)}%`,
                              }}
                            />
                          </div>
                          <small>{day.day.slice(5)}</small>
                        </li>
                      ))}
                    </ol>
                  </article>
                );
              })}
              {!data.daily_energy_trend.length && (
                <p className="muted">最近 30 日暂无日电量观测。</p>
              )}
            </section>
          )}
          {!showDaily && data.energy_trend !== null && (
            <section
              className="operations-observations operations-energy-trends"
              aria-label="最近12个月日电量趋势"
            >
              <h3>最近12个月日电量观测</h3>
              <p className="muted">
                {data.trend_start_date} 至 {data.trend_end_date}
                ，截至所选日期；空白月份未观测，不填零。
              </p>
              {data.energy_trend.map((stream) => {
                const max = Math.max(
                  ...stream.months.map((month) =>
                    month.kwh == null ? 0 : Number(month.kwh),
                  ),
                  1,
                );
                return (
                  <article className="operations-trend" key={stream.source}>
                    <h4>{stream.source}</h4>
                    <ol>
                      {stream.months.map((month) => (
                        <li
                          key={month.month}
                          title={`${month.month}：${number(month.kwh)} kWh，${month.records}条记录`}
                        >
                          <div className="operations-trend-track">
                            <span
                              data-observed={month.kwh !== null}
                              style={{
                                height:
                                  month.kwh === null
                                    ? "14px"
                                    : `${Math.max(2, (Number(month.kwh) / max) * 100)}%`,
                              }}
                            />
                          </div>
                          <strong>{number(month.kwh)}</strong>
                          <small>{month.month.slice(0, 7)}</small>
                        </li>
                      ))}
                    </ol>
                  </article>
                );
              })}
              {!data.energy_trend.length && (
                <p className="muted">最近12个月暂无日电量来源记录。</p>
              )}
            </section>
          )}
          <details className="quality-method">
            <summary>总览统计口径</summary>
            <p>{data.notice}</p>
          </details>
        </>
      )}
    </section>
  );
}
