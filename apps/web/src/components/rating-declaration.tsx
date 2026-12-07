"use client";

import { useState, type ReactNode } from "react";
import type { ApiSchemas } from "../lib/typed-api";
import { StationSupportProfile } from "./rating-data-support";
import { Stars } from "./list-kit";
import { prototypeRatingCategoryLabels } from "./rating-category-labels";
import { StatusTag } from "./ui/status-tag";

type Application = ApiSchemas["RatingApplicationDetail"];
type Indicator = NonNullable<Application["rule_snapshot"]["indicators"]>[number];

const fieldNames: Record<string, string> = {
  expert_score: "专家评分",
  station_power_kw: "场站总功率",
  equipment_count: "设备数量",
  connector_count: "枪口数量",
};

/**
 * Prototype FVQsAcwxG (申报明细): 汇总评分 / 场站数据 at the top right, the station card with
 * its total score, then one table per category where expert-scored items take a score.
 * Materials, the calculation trail and the history stay in the folded 申报材料与办理记录.
 */
export function RatingDeclaration({
  detail,
  statusLabel,
  statusTone,
  kindLabel,
  scores,
  onScore,
  scoring,
  summaryAction,
  canStationData,
  busy,
  onStationData,
  onClose,
  record,
  dialog,
  shows,
}: {
  detail: Application;
  /** Indicators taking part in this declaration's calculation. */
  shows: (indicator: Indicator) => boolean;
  statusLabel: string;
  statusTone: string;
  kindLabel: string;
  scores: Record<string, string>;
  onScore: (code: string, value: string) => void;
  /** Whether expert-scored items are editable now. */
  scoring: boolean;
  /** Label of the step the dialog handles now (汇总评分 / 发布公示 / 摘牌办理), or null. */
  summaryAction: string | null;
  canStationData: boolean;
  busy: boolean;
  onStationData: () => void;
  onClose: () => void;
  record: ReactNode;
  dialog: (close: () => void, label: string) => ReactNode;
}) {
  const [summarizing, setSummarizing] = useState(false);
  const rules = detail.rule_snapshot;
  const { total, stars } = detail.calculation;
  const v2 = rules.configuration_version === 2;
  const details = detail.calculation.details ?? [];
  const categories = rules.categories?.length
    ? rules.categories
    : [{ code: "legacy", name: "未分组指标", weight: null }];
  const indicators = (code: string) =>
    (rules.indicators ?? []).filter((i) => (i.category ?? "legacy") === code && shows(i));
  const runtime = (i: Indicator) => v2 && i.source === "runtime";
  const weight = (i: Indicator) => {
    const row = details.find((item) => item.code === i.code);
    return row?.effective_weight_percent != null
      ? `${Number(row.effective_weight_percent).toFixed(2)}%`
      : String(i.weight);
  };
  return (
    <section className="record-detail business-record-detail rating-declaration" aria-label="星级申报详情">
      <div className="panel-title">
        <div className="detail-heading">
          <h2>RATE-{detail.id} · 申报明细</h2>
          <p>
            {kindLabel}
            <StatusTag tone={statusTone}>{statusLabel}</StatusTag>
          </p>
        </div>
        <div className="action-row view-heading-actions">
          {detail.has_report && (
            <a className="outline export-link" href={`/api/v1/ratings/applications/${detail.id}/report`}>
              下载评价报告
            </a>
          )}
          {summaryAction && (
            <button type="button" className="primary" disabled={busy} onClick={() => setSummarizing(true)}>
              {summaryAction}
            </button>
          )}
          {canStationData && (
            <button type="button" className="outline" aria-label="场站运营数据" disabled={busy} onClick={onStationData}>
              场站数据
            </button>
          )}
          <button type="button" className="outline" aria-label="关闭评价详情" disabled={busy} onClick={onClose}>
            返回
          </button>
        </div>
      </div>
      <div className="rating-declaration-body">
        <StationSupportProfile
          stationId={detail.station_id}
          label="申报场站"
          showPhoto
          aside={
            <div className="rating-total" aria-label="评审总分">
              <small>评审总分</small>
              <strong>{total ?? "—"}</strong>
              <div className="rating-total-stars">
                {stars != null && <span aria-hidden="true"><Stars value={stars} /></span>}
                <small>{stars == null ? "待定级" : `建议 ${stars} 星`}</small>
              </div>
            </div>
          }
        />
        {categories.map((category) => {
          const score = detail.calculation.categories?.find((row) => row.code === category.code)?.score;
          const categoryName = detail.is_demo
            ? prototypeRatingCategoryLabels[category.name] ?? category.name
            : category.name;
          const items = indicators(category.code);
          return (
            <section className="review-block rating-category" key={category.code} aria-label={categoryName}>
              <h3>
                <span>{categoryName}</span>
                {category.weight !== null && <em className="rating-weight">权重 {category.weight}%</em>}
                {category.code !== "legacy" && <small>分类得分：{score ?? "--"}</small>}
              </h3>
              <div className="table-wrap" role="region" aria-label={`${categoryName}评分表`} tabIndex={0}>
                <table className="fit-table">
                  <colgroup>
                    <col className="rating-indicator-col" />
                    <col className="rating-weight-col" />
                    <col className="rating-source-col" />
                    <col className="rating-dimension-col" />
                    <col className="rating-score-col" />
                  </colgroup>
                  <thead>
                    <tr>
                      {["指标名称", "指标权重", "数据来源", "数据维度", "评分"].map((label) => (
                        <th key={label} scope="col">{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((i) => {
                      const row = details.find((item) => item.code === i.code);
                      const platform = runtime(i);
                      return (
                        <tr key={i.code}>
                          <td>{i.name}</td>
                          <td>{weight(i)}</td>
                          <td>{platform ? "平台数据" : "专家评分"}</td>
                          <td>{fieldNames[row?.field_name ?? i.field_name ?? ""] ?? (platform ? "平台指标" : "人工评分")}</td>
                          <td>
                            {!platform && scoring ? (
                              <input
                                className="rating-score-input"
                                aria-label={`复核-${i.code}`}
                                type="number"
                                min={0}
                                max={v2 ? 100 : i.max_score}
                                step="0.01"
                                disabled={busy}
                                value={scores[i.code] ?? ""}
                                onChange={(e) => onScore(i.code, e.target.value)}
                              />
                            ) : platform ? (
                              <>
                                {row?.score ?? "--"}
                                <small className="rating-raw-score muted">原值 {row?.raw_value ?? "缺失"}</small>
                              </>
                            ) : (
                              (detail.current_scores?.[i.code] ?? "--")
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {!items.length && <tr><td colSpan={5} className="muted">当前分类暂无参评指标</td></tr>}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
        <details className="review-history">
          <summary>申报材料与办理记录</summary>
          {record}
        </details>
      </div>
      {summarizing && summaryAction && dialog(() => setSummarizing(false), summaryAction)}
    </section>
  );
}
