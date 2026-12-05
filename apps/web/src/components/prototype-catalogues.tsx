"use client";
import { useEffect, useRef, useState } from "react";
import type { RatingStandardFocus } from "./rating-standard-form";
import type { ApiSchemas } from "../lib/typed-api";
import {
  useBusinessQueue,
  loadRatingQueue,
  QueueFilters,
  QueuePagination,
} from "./business-queue";
import { BusinessExports } from "./business-exports";
export function SubsidyRuleOverview({
  policies,
}: {
  policies: ApiSchemas["SubsidyPolicyResponse"][];
}) {
  const [id, setId] = useState("");
  const selected = policies.find((p) => String(p.id) === id) ?? policies[0],
    rules = selected?.device_rules;
  return (
    <section className="prototype-rule-overview" aria-label="充换电补贴规则">
      <h3>充换电补贴规则</h3>
      <label>
        选定政策版本
        <select
          aria-label="规则配置政策版本"
          value={selected?.id ?? ""}
          onChange={(e) => setId(e.target.value)}
        >
          {policies.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.code} V{p.version}
            </option>
          ))}
        </select>
      </label>
      <div className="prototype-rule-grid">
        {[
          ["充电补贴标准", selected ? `${selected.rate} 元/度` : "待配置"],
          ["换电补贴标准", rules ? `${rules.swap_rate} 元/度` : "未配置"],
          [
            "补贴生成周期",
            rules
              ? { day: "日", month: "月", year: "年" }[rules.generation_period]
              : "未配置",
          ],
          [
            "故障率门槛",
            rules ? `严格小于 ${rules.fault_rate_below}%` : "未配置",
          ],
          [
            "离线率门槛",
            rules ? `严格小于 ${rules.offline_rate_below}%` : "未配置",
          ],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </div>
      <h4>评分标准系数</h4>
      <div className="prototype-coefficients">
        {["0", "1", "2", "3", "4", "5"].map((star) => (
          <div key={star}>
            <span>{star === "0" ? "无星" : star + "星"}</span>
            <strong>
              {rules?.star_coefficients[
                star as keyof typeof rules.star_coefficients
              ] ?? "未配置"}
            </strong>
          </div>
        ))}
      </div>
      <p className="muted">
        选定版本只读。修改规则请创建新版本，已提交核算继续引用原版本；生成周期配置不代表定时生成服务已接通。
      </p>
    </section>
  );
}
function configuredWeight(value: string) {
  const display = value.includes(".")
    ? value.replace(/0+$/, "").replace(/\.$/, "")
    : value;
  return `${display}%`;
}

const categoryNames: Record<string, string> = {
  设施设备: "设施与设备",
  运维安全: "运维与安全",
  服务体验: "服务与体验",
  环境配套: "环境与配套",
};

type Standard = ApiSchemas["RatingStandardResponse"];
const dimensions: Record<string, string> = {
  station_power_kw: "台账场站功率",
  equipment_count: "设备数量",
  connector_count: "枪口数量",
};

export function RatingIndicatorCatalogue({
  standards,
  onConfigure,
  busy,
}: {
  standards: Standard[];
  onConfigure?: (standard?: Standard, focus?: RatingStandardFocus) => void;
  busy: boolean;
}) {
  const [detailCode, setDetailCode] = useState<string | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (detailCode) detailRef.current?.focus();
  }, [detailCode]);
  const standard = standards.find(
    (s) => s.enabled && s.activation_state !== "scheduled",
  );
  const categories = standard?.rules.categories?.length
    ? standard.rules.categories
    : [{ code: "general", name: "综合指标", weight: "1" }];
  function categoryName(code?: string | null) {
    const name = categories.find((category) => category.code === code)?.name;
    if (!name) return "综合指标";
    return standard?.code === "SC-RONGHUB-SHOWCASE"
      ? (categoryNames[name] ?? name)
      : name;
  }
  const indicators = standard?.rules.indicators ?? [];
  const isActive = (indicator: (typeof indicators)[number]) =>
    standard?.rules.indicator_status_version !== 1 ||
    indicator.enabled === true;
  const indicatorStatus = (indicator: (typeof indicators)[number]) =>
    indicator.enabled == null
      ? "历史未留存"
      : indicator.enabled
        ? "已启用"
        : "已停用";
  const configure = onConfigure;
  const detail = indicators.find(
    (indicator) => `${standard?.id}:${indicator.code}` === detailCode,
  );
  return (
    <section
      className="prototype-indicator-catalogue"
      aria-label="分类评价指标"
    >
      <div className="prototype-query rating-catalogue-toolbar">
        {configure && !detail && (
          <div className="action-row rating-catalogue-actions">
            {standard && (
              <>
                <button
                  type="button"
                  className="outline"
                  disabled={busy}
                  onClick={() => configure(standard, { kind: "categories" })}
                >
                  分类权重配置
                </button>
                <button
                  type="button"
                  className="outline"
                  disabled={busy}
                  onClick={() => configure(standard, { kind: "thresholds" })}
                >
                  星级配置
                </button>
              </>
            )}
            <button
              type="button"
              className="primary"
              disabled={busy || indicators.length >= 50}
              onClick={() =>
                configure(standard, standard ? { kind: "add" } : undefined)
              }
            >
              新增指标
            </button>
          </div>
        )}
      </div>
      {standard && detail ? (
        <div
          ref={detailRef}
          tabIndex={-1}
          className="rating-catalogue-detail"
          role="region"
          aria-label="指标详情"
        >
          <div className="action-row rating-catalogue-detail-heading">
            <h3>{detail.name}</h3>
            <button
              type="button"
              className="outline"
              onClick={() => setDetailCode(null)}
            >
              返回指标列表
            </button>
          </div>
          <dl className="station-summary-grid">
            {[
              ["所属维度", categoryName(detail.category)],
              ["指标权重", configuredWeight(detail.weight)],
              [
                "数据来源",
                detail.source === "runtime" ? "平台数据" : "专家评审",
              ],
              ["数据维度", dimensions[detail.field_name ?? ""] ?? "—"],
              ["状态", indicatorStatus(detail)],
              ["生效日期", detail.effective_from ?? "未留存"],
              ["指标说明", detail.description ?? "未留存"],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <h4>阈值配置</h4>
          {detail.bands?.length ? (
            <div className="table-wrap">
              <table aria-label="指标阈值配置">
                <thead>
                  <tr>
                    <th>阈值区间</th>
                    <th>档位说明</th>
                    <th>得分</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.bands.map((band) => (
                    <tr key={band.lower}>
                      <td>
                        [{band.lower}, {band.upper ?? "无上限"})
                      </td>
                      <td>{band.label}</td>
                      <td>{band.score}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">历史分档未留存</p>
          )}
        </div>
      ) : standard ? (
        <div className="rating-category-list">
          {categories.map((category) => {
            const members = indicators.filter(
              (indicator) =>
                !standard.rules.categories?.length ||
                indicator.category === category.code,
            );
            const active = members.filter(isActive);
            const title = categoryName(category.code);
            return (
              <section
                className="panel rating-category-card"
                key={category.code}
                aria-label={title}
              >
                <header>
                  <h3>{title}</h3>
                  {standard.rules.categories?.length ? (
                    <span className="rating-category-weight">
                      权重 {configuredWeight(category.weight)}
                    </span>
                  ) : null}
                </header>
                {members.length ? (
                  <div className="table-wrap">
                    <table
                      className="indicator-catalogue-table"
                      aria-label={`${title}指标`}
                    >
                      <colgroup>
                        {[24, 10, 13, 13, 9, 13, 18].map((width, index) => (
                          <col key={index} style={{ width: `${width}%` }} />
                        ))}
                      </colgroup>
                      <thead>
                        <tr>
                          <th scope="col">指标名称</th>
                          <th scope="col" className="numeric-cell">
                            指标权重
                          </th>
                          <th scope="col">数据来源</th>
                          <th scope="col">数据维度</th>
                          <th scope="col">状态</th>
                          <th scope="col">生效日期</th>
                          <th scope="col">操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {members.map((indicator) => {
                          const soleActive =
                            isActive(indicator) && active.length === 1;
                          return (
                            <tr key={indicator.code}>
                              <td>{indicator.name}</td>
                              <td className="numeric-cell">
                                {configuredWeight(indicator.weight)}
                              </td>
                              <td>
                                {indicator.source === "runtime"
                                  ? "平台数据"
                                  : "专家评审"}
                              </td>
                              <td>
                                {dimensions[indicator.field_name ?? ""] ?? "—"}
                              </td>
                              <td>{indicatorStatus(indicator)}</td>
                              <td>{indicator.effective_from ?? "未留存"}</td>
                              <td>
                                <div className="record-row-actions">
                                  <button
                                    type="button"
                                    className="outline"
                                    onClick={() =>
                                      setDetailCode(
                                        `${standard.id}:${indicator.code}`,
                                      )
                                    }
                                  >
                                    详情
                                  </button>
                                  {configure && (
                                    <>
                                      <button
                                        type="button"
                                        className="outline"
                                        disabled={busy}
                                        onClick={() =>
                                          configure(standard, {
                                            kind: "edit",
                                            code: indicator.code,
                                          })
                                        }
                                      >
                                        修改
                                      </button>
                                      <button
                                        type="button"
                                        className="outline"
                                        disabled={busy || soleActive}
                                        title={
                                          soleActive
                                            ? "此分类须保留至少一项启用指标"
                                            : "从新版本移除"
                                        }
                                        onClick={() =>
                                          configure(standard, {
                                            kind: "remove",
                                            code: indicator.code,
                                          })
                                        }
                                      >
                                        删除
                                      </button>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="empty">此分类暂无指标</p>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <p className="empty">暂无可展示的评价标准</p>
      )}
    </section>
  );
}
export function RatingCollaboration({
  onOpen,
  busy,
}: {
  onOpen: (id: number) => void;
  busy: boolean;
}) {
  const queue = useBusinessQueue(loadRatingQueue);
  const [selection, setSelection] = useState<number[]>([]);
  return (
    <section
      className="panel prototype-collaboration"
      aria-label="监管协同应用"
    >
      <div className="panel-title">
        <div>
          <h2>监管协同应用</h2>
          <p>按申报与场站核对同步范围；外部监管系统尚未接通</p>
        </div>
      </div>
      <QueueFilters
        queue={queue}
        label="协同申报"
        busy={busy}
        statuses={{
          submitted: "待评星",
          reviewed: "已复核",
          published: "已公示",
          delisted: "已摘牌",
        }}
        onSearch={() => setSelection([])}
      />
      <div className="prototype-shortcuts">
        <button disabled>同步当前结果</button>
        <button disabled>全部同步</button>
        <span>已勾选 {selection.length} 条 · 未执行外部同步</span>
      </div>
      <BusinessExports
        module="ratings"
        query={queue.query}
        busy={queue.loading || busy}
      />
      {queue.error && (
        <p className="error" role="alert">
          {queue.error}
        </p>
      )}
      <div className="table-wrap">
        <table className="aligned-records">
          <thead>
            <tr>
              {[
                "选择",
                "场站编号",
                "场站 / 运营商",
                "申报时间",
                "评星状态",
                "当前星级",
                "有效期至",
                "操作",
              ].map((s) => (
                <th
                  key={s}
                  className={s === "当前星级" ? "numeric-cell" : undefined}
                >
                  {s}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {queue.rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <input
                    aria-label={`选择同步申报 ${row.id}`}
                    type="checkbox"
                    checked={selection.includes(row.id)}
                    onChange={(e) =>
                      setSelection(
                        e.target.checked
                          ? [...selection, row.id]
                          : selection.filter((id) => id !== row.id),
                      )
                    }
                  />
                </td>
                <td>{row.station_code || "未提供"}</td>
                <td>
                  {row.station_name}
                  <small>{row.operator_name}</small>
                </td>
                <td>
                  {row.last_submitted_at
                    ? new Date(row.last_submitted_at).toLocaleString("zh-CN", {
                        timeZone: "Asia/Shanghai",
                      })
                    : "未留存"}
                </td>
                <td>
                  {{
                    draft: "草稿",
                    submitted: "待评星",
                    reviewed: "已复核",
                    published: "已公示",
                    delisted: "已摘牌",
                    rejected: "已退回",
                    withdrawn: "已撤回",
                    superseded: "已替代",
                    appealed: "申诉中",
                  }[row.status] ?? row.status}
                </td>
                <td className="numeric-cell">
                  {row.current_station_result?.effective_stars ?? "未确认"}
                </td>
                <td>{row.current_station_result?.valid_until ?? "未确认"}</td>
                <td>
                  <button
                    className="outline"
                    disabled={busy}
                    onClick={() => onOpen(row.id)}
                  >
                    查看申报档案
                  </button>
                  <button disabled>同步</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!queue.loading && !queue.rows.length && (
        <p className="empty">当前条件下暂无申报记录</p>
      )}
      <QueuePagination queue={queue} label="协同申报" busy={busy} />
    </section>
  );
}
