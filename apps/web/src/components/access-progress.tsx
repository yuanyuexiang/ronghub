"use client";

import { useEffect, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { QueryBar, StationSearch } from "./list-kit";

type Detail = ApiSchemas["StationApplicationDetail"];
type Context = ApiSchemas["ReviewContext"];
type Station = { id: number; name: string };

const kinds: Record<string, string> = {
  access: "首次接入",
  acceptance: "竣工验收",
  commission: "投运申请",
  decommission: "核销申请",
  change: "信息变更",
};
const statuses: Record<string, string> = {
  draft: "待提交",
  submitted: "审核中",
  approved: "已通过",
  rejected: "已驳回",
  withdrawn: "已撤回",
};
const steps: Record<string, string> = {
  create: "创建申请",
  submit: "提交审核",
  approve: "审核通过",
  reject: "审核驳回",
  withdraw: "撤回申请",
};
const stationTypes: Record<string, string> = {
  charging: "充电站",
  swapping: "换电站",
  mixed: "充换电站",
};
const tariffs: Record<string, string> = {
  commercial: "商业用电",
  general_industrial: "一般工商业用电",
  large_industrial: "大工业用电",
  other: "其他",
};
const supplies: Record<string, string> = { direct: "直供电", transferred: "转供电" };
const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "medium",
  timeStyle: "medium",
});
const time = (value?: string | null) => (value ? clock.format(new Date(value)) : "—");

/**
 * Prototype hXzkOLzIR (场站接入进度查看): one station at a time, its latest application
 * with station, contact and supply facts on the left and the review progress on the right.
 */
export function AccessProgress({
  initialStation,
  onHandle,
}: {
  initialStation?: Station;
  onHandle: (applicationId: number) => void;
}) {
  const [draft, setDraft] = useState<Station | null>(initialStation ?? null);
  const [station, setStation] = useState<Station | null>(initialStation ?? null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [context, setContext] = useState<Context | null>(null);
  const [labels, setLabels] = useState<Record<string, Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void typedApi.GET("/api/v1/map/options", { cache: "no-store" }).then(({ data }) => {
      if (data) setLabels(data.classifications as unknown as Record<string, Record<string, string>>);
    });
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    (async () => {
      // Without a chosen station, open the most recent application.
      const listed = await typedApi.GET("/api/v1/applications", {
        params: {
          query: { station_id: station?.id, page: 1, page_size: 1 },
        },
        signal: controller.signal,
        cache: "no-store",
      });
      if (!listed.data) throw new Error(apiError(listed.error, "接入进展读取失败"));
      const latest = listed.data.items[0];
      if (!latest) {
        setDetail(null);
        setContext(null);
        return;
      }
      const [read, evidence] = await Promise.all([
        typedApi.GET("/api/v1/applications/{application_id}", {
          params: { path: { application_id: latest.id } },
          signal: controller.signal,
          cache: "no-store",
        }),
        typedApi.GET("/api/v1/applications/{application_id}/review-context", {
          params: { path: { application_id: latest.id } },
          signal: controller.signal,
          cache: "no-store",
        }),
      ]);
      if (!read.data) throw new Error(apiError(read.error, "接入进展读取失败"));
      if (controller.signal.aborted) return;
      setDetail(read.data);
      setContext(evidence.data ?? null);
      if (!station) setDraft({ id: latest.station_id, name: latest.station_name });
    })()
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "接入进展读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [station]);
  const profile = context?.content.source_profile;
  const facilities = profile?.facilities;
  const contact = (context?.content.payload?.contact ?? detail?.payload?.contact) as
    | { name?: string | null; phone?: string | null }
    | undefined;
  const submitted = [...(detail?.history ?? [])].reverse().find((h) => h.action === "submit");
  const materials = context?.content.materials ?? [];
  const categories = context?.category_options ?? {};
  const reviews = (detail?.history ?? []).filter((h) =>
    ["submit", "approve", "reject", "withdraw"].includes(h.action),
  );
  return (
    <section className="record-pane access-progress" aria-label="场站接入进度查看">
      <h2 className="sr-only">场站接入进度查看</h2>
      <QueryBar
        rememberFold={false}
        busy={busy}
        searchLabel="查询接入进展"
        resetLabel="重置接入进展"
        onSearch={() => setStation(draft ? { ...draft } : null)}
        onReset={() => {
          setDraft(null);
          setStation(null);
        }}
      >
        <StationSearch
          ariaLabel="进展场站名称"
          value={draft}
          onSelect={(next) => setDraft(next)}
        />
      </QueryBar>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {busy && !detail && (
        <p className="empty" role="status">
          正在读取接入进展…
        </p>
      )}
      {!busy && !error && !detail && (
        <p className="empty">{station ? "该场站暂无接入申请" : "暂无接入申请"}</p>
      )}
      {detail && (
        <div className="access-progress-body">
          <div className="access-progress-main">
            <section className="review-block" aria-label="场站信息">
              <h3>场站信息</h3>
              <dl className="review-facts">
                <div>
                  <dt>运营商名称</dt>
                  <dd>{detail.operator_name}</dd>
                </div>
                <div>
                  <dt>场站名称</dt>
                  <dd>{detail.station_name}</dd>
                </div>
                <div>
                  <dt>场站种类</dt>
                  <dd>{profile ? (stationTypes[profile.station_type] ?? "未知") : "—"}</dd>
                </div>
                <div>
                  <dt>场站地址</dt>
                  <dd>
                    {profile?.address || detail.station_address || "—"}
                  </dd>
                </div>
                <div>
                  <dt>场站类型</dt>
                  <dd>{profile ? (labels.usage_type?.[profile.usage_type] ?? "未知") : "—"}</dd>
                </div>
                <div>
                  <dt>建设场所</dt>
                  <dd>
                    {profile ? (labels.construction_site?.[profile.construction_site] ?? "未知") : "—"}
                  </dd>
                </div>
                <div>
                  <dt>车位数量</dt>
                  <dd>{facilities?.parking_spaces ?? "未提供"}</dd>
                </div>
              </dl>
            </section>
            <section className="review-block" aria-label="联系信息">
              <h3>联系信息</h3>
              <dl className="review-facts">
                <div>
                  <dt>联系人</dt>
                  <dd>{contact?.name || "未填写"}</dd>
                </div>
                <div>
                  <dt>联系方式</dt>
                  <dd>{contact?.phone || "未填写"}</dd>
                </div>
              </dl>
            </section>
            <section className="review-block" aria-label="供电信息">
              <h3>供电信息</h3>
              <dl className="review-facts">
                <div>
                  <dt>是否独立报装</dt>
                  <dd>
                    {facilities?.independent_connection == null
                      ? "未提供"
                      : facilities.independent_connection
                        ? "是"
                        : "否"}
                  </dd>
                </div>
                <div>
                  <dt>报装电源容量</dt>
                  <dd>
                    {facilities?.supply_capacity
                      ? `${facilities.supply_capacity}${facilities.supply_capacity_unit === "unknown" ? "" : (facilities.supply_capacity_unit ?? "")}`
                      : "未提供"}
                  </dd>
                </div>
                <div>
                  <dt>站点额定总功率</dt>
                  <dd>{profile ? `${profile.power_kw}kW` : "—"}</dd>
                </div>
                <div>
                  <dt>供电类型</dt>
                  <dd>{facilities?.supply_type ? supplies[facilities.supply_type] : "未提供"}</dd>
                </div>
                <div>
                  <dt>电费类型</dt>
                  <dd>
                    {facilities?.electricity_tariff ? tariffs[facilities.electricity_tariff] : "未提供"}
                  </dd>
                </div>
              </dl>
            </section>
            <section className="review-block" aria-label="申请材料">
              <h3>申请材料</h3>
              {materials.length ? (
                <div className="access-progress-materials">
                  <ul className="progress-materials">
                    {materials.map((item) => (
                      <li key={item.id}>
                        <span>{(item.category && categories[item.category]) || "其他材料"}</span>
                        <a href={`/api/v1/attachments/${item.id}/download`}>{item.filename}</a>
                      </li>
                    ))}
                  </ul>
                  <a
                    className="outline export-link"
                    href={`/api/v1/applications/${detail.id}/attachments/archive`}
                  >
                    下载全部材料
                  </a>
                </div>
              ) : (
                <p className="muted">尚未上传申请材料</p>
              )}
            </section>
          </div>
          <div className="access-progress-side" role="complementary" aria-label="申请信息">
            <section className="review-block">
              <h3>申请信息</h3>
              <dl className="review-facts">
                <div>
                  <dt>申请类型</dt>
                  <dd>{kinds[detail.kind] ?? detail.kind}</dd>
                </div>
                <div>
                  <dt>提交人</dt>
                  <dd>{submitted?.actor_name || "—"}</dd>
                </div>
                <div>
                  <dt>提交时间</dt>
                  <dd>{time(detail.last_submitted_at)}</dd>
                </div>
                <div>
                  <dt>审核状态</dt>
                  <dd>
                    <em className={detail.status === "approved" ? "green" : detail.status === "rejected" ? "red" : "amber"}>
                      {statuses[detail.status] ?? detail.status}
                    </em>
                  </dd>
                </div>
              </dl>
              <div className="action-row access-progress-actions">
                <button type="button" className="outline" onClick={() => onHandle(detail.id)}>
                  前往接入申请办理
                </button>
              </div>
            </section>
            <section className="review-block">
              <h3>审核进度</h3>
              <ol className="progress-timeline">
                {reviews.map((item, index) => (
                  <li key={index} className={`step-${item.action}`}>
                    <b>{item.action === "submit" ? "审核中" : steps[item.action]}</b>
                    <small>{time(item.created_at)}</small>
                    {item.action === "reject" && item.comment && <p>驳回原因：{item.comment}</p>}
                  </li>
                ))}
                {!reviews.length && <li className="muted">尚未提交审核</li>}
              </ol>
            </section>
          </div>
        </div>
      )}
    </section>
  );
}
