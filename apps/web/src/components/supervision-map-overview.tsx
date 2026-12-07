import { Fragment, useEffect, useRef, useState } from "react";
import type { ApiSchemas } from "../lib/typed-api";
import { Stars } from "./list-kit";
import type { StationPoint } from "./station-map-types";

const number = new Intl.NumberFormat("zh-CN");
const count = (value?: number | null) =>
  value == null ? "—" : number.format(value);
const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "medium",
  timeStyle: "medium",
});
const connectorStates = [
  ["occupied", "占用"],
  ["charging", "充电"],
  ["available", "空闲"],
  ["offline", "离线"],
  ["fault", "故障"],
] as const;

function ConnectorStatusStrip({
  values,
}: {
  values: Record<(typeof connectorStates)[number][0], number> | null;
}) {
  return (
    <dl className="supervision-connector-states" aria-label="充电枪状态计数">
      {connectorStates.map(([key, label]) => (
        <div key={key}>
          <dt>
            <i className={`map-dot state-${key}`} />
            {label}
          </dt>
          <dd>{values ? number.format(values[key]) : "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function SupervisionMapOverview({
  overview,
  canReadApplications,
}: {
  overview?: ApiSchemas["MapOverview"] | null;
  canReadApplications: boolean;
}) {
  const operators = overview?.operator_totals;
  return (
    <section className="supervision-map-overview" aria-label="场站与运营商概况">
      <div className="supervision-map-totals">
        {(["charging", "swapping"] as const).map((kind) => {
          const values = overview?.[kind];
          return (
            <article className="panel" key={kind}>
              <h2>
                {kind === "charging" ? "充电站" : "换电站"}
                <small>（个）</small>
              </h2>
              <strong>{values ? number.format(values.total) : "—"}</strong>
              <div className="supervision-total-breakdown">
                <span>
                  运营中 <b>{values?.operating ?? "—"}</b>
                </span>
                <span
                  title={canReadApplications ? undefined : "需接入审核查看权限"}
                >
                  待审核 <b>{values?.pending_review ?? "—"}</b>
                </span>
                <span>
                  星级电站 <b>{values?.starred ?? "—"}</b>
                </span>
              </div>
            </article>
          );
        })}
        <article className="panel" aria-label="运营商统计">
          <h2>
            运营商<small>（个）</small>
          </h2>
          <strong title="企业维度统计，按归属地区及运营商筛选">
            {count(operators?.total)}
          </strong>
          <dl className="supervision-operator-breakdown">
            <div>
              <dt>待审核</dt>
              <dd>{count(operators?.pending_review)}</dd>
            </div>
            <div>
              <dt>运营中</dt>
              <dd>{count(operators?.operating)}</dd>
            </div>
            <div>
              <dt>审核驳回</dt>
              <dd>{count(operators?.rejected)}</dd>
            </div>
          </dl>
        </article>
      </div>
      <div className="panel supervision-connector-strip">
        <h2>充电枪状态</h2>
        <ConnectorStatusStrip
          values={
            overview?.observed_connectors
              ? {
                  ...overview,
                  charging: overview.charging_connectors,
                }
              : null
          }
        />
        <small>最近同步快照</small>
      </div>
      <p className="supervision-map-update">
        场站数据最近同步至{" "}
        {overview?.latest_sync_at
          ? clock.format(new Date(overview.latest_sync_at))
          : "—"}{" "}
        · 页面每分钟刷新
      </p>
    </section>
  );
}

export function MapStationStars({ stars }: { stars: number | null }) {
  return stars !== null && stars > 0 ? (
    <span className="supervision-map-stars">
      <Stars value={stars} />
      <span>{stars} 星</span>
    </span>
  ) : (
    <small className="muted">暂无有效星级</small>
  );
}

export function SupervisionMapDetail({
  point,
  details,
  loading,
  canViewRating,
  onViewRating,
  onViewLedger,
  onClose,
}: {
  point: StationPoint;
  details: ApiSchemas["StationDetail"] | null;
  loading: boolean;
  canViewRating: boolean;
  onViewRating?: () => void;
  onViewLedger?: () => void;
  onClose: () => void;
}) {
  const detailRef = useRef<HTMLElement>(null);
  useEffect(() => {
    detailRef.current?.focus({
      preventScroll: !window.matchMedia("(max-width: 900px)").matches,
    });
  }, [point.id]);
  const isSwapping = point.station_type === "swapping";
  const hasSwapFacilities = isSwapping || point.station_type === "mixed";
  const kind =
    { charging: "充电站", swapping: "换电站", mixed: "充换电站" }[
      point.station_type as "charging" | "swapping" | "mixed"
    ] ?? "场站";
  const snapshot = details?.connector_snapshot;
  const demoSource = details?.source === "demo" || details?.source.startsWith("ronghub-showcase");
  const contact = loading
    ? "读取中"
    : details
      ? details.contact_accessible
        ? "未提供"
        : "当前账号无查看权限"
      : "暂不可用";
  return (
    <section
      ref={detailRef}
      className="supervision-map-detail"
      aria-label="场站详情"
      tabIndex={-1}
    >
      <div className="supervision-map-detail-header">
        <span className="muted">{kind}</span>
        <button className="outline" onClick={onClose}>
          返回场站列表
        </button>
      </div>
      <h3>{point.name}</h3>
      {canViewRating && <MapStationStars stars={point.effective_stars} />}
      <dl className="supervision-map-detail-fields">
        <dt>备案编号</dt>
        <dd>
          {details?.facilities.filing_code || (loading ? "读取中" : "未提供")}
        </dd>
        {!isSwapping && (
          <>
            <dt>终端数量（根）</dt>
            <dd>{point.connectors}</dd>
          </>
        )}
        <dt>场站地址</dt>
        <dd>{point.address || "未提供"}</dd>
        <dt>运营商</dt>
        <dd>{point.operator_name}</dd>
        <dt>服务电话</dt>
        <dd>{details?.operator_service_phone || contact}</dd>
        <dt>联系人</dt>
        <dd>{details?.contact?.name || contact}</dd>
      </dl>
      {!isSwapping && (
        <>
          <h4>充电枪状态</h4>
          <ConnectorStatusStrip
            values={snapshot?.observed_count ? snapshot : null}
          />
          <small className="muted">
            {loading
              ? "正在读取快照…"
              : snapshot?.observed_count
                ? `已观察 ${snapshot.observed_count} / 台账 ${point.connectors} 根`
                : "暂无充电枪状态快照"}
          </small>
        </>
      )}
      {hasSwapFacilities && (
        <section aria-label="换电设备与状态" className="supervision-map-swap">
          <h4>换电设备与状态 <span className="source-unconnected">未接入</span></h4>
          <p className="muted">电池型号、柜包库存和换电耗时由运营商换电系统提供。</p>
          <dl className="supervision-map-detail-fields">
            {["支持电池型号", "电池柜", "电池包", "换电时长"].map((label) => (
              <Fragment key={label}>
                <dt>{label}</dt>
                <dd>—</dd>
              </Fragment>
            ))}
          </dl>
        </section>
      )}
      <details className="supervision-map-sources">
        <summary>数据来源与维护</summary>
        <dl>
          {canViewRating && (
            <>
              <dt>场站星级</dt>
              <dd>运营商提交评星或复评申请，协会评审并公示后，地图按当前有效结果展示。</dd>
            </>
          )}
          <dt>备案编号、地址与坐标</dt>
          <dd>
            {demoSource
              ? "当前场站使用本地演示台账。正式数据由客户场站接口同步。"
              : "来自场站数据同步。请在来源平台更正，平台同步后可在场站台账核对。"}
          </dd>
          {details?.contact_accessible && (
            <>
              <dt>服务电话与联系人</dt>
              <dd>服务电话来自运营商企业资料，可在「场站运营商管理」维护。场站联系人来自同步资料。</dd>
            </>
          )}
        </dl>
        {(onViewRating || onViewLedger) && (
          <div className="action-row">
            {onViewRating && <button className="outline" onClick={onViewRating}>查看评价结果</button>}
            {onViewLedger && <button className="outline" onClick={onViewLedger}>查看场站台账</button>}
          </div>
        )}
      </details>
      <StationPhoto key={point.id} id={point.id} name={point.name} />
    </section>
  );
}

/** Site photo from the station's submitted filing; a placeholder when none. */
function StationPhoto({ id, name }: { id: number; name: string }) {
  const [state, setState] = useState<"loading" | "shown" | "missing">("loading");
  return (
    <figure className={`supervision-map-photo ${state}`}>
      {state !== "missing" && (
        // eslint-disable-next-line @next/next/no-img-element -- private API image, no optimizer
        <img
          src={`/api/v1/map/stations/${id}/photo`}
          alt={`${name} 场站照片`}
          onLoad={() => setState("shown")}
          onError={() => setState("missing")}
        />
      )}
      {state === "missing" && <figcaption className="muted">暂无场站照片</figcaption>}
    </figure>
  );
}
