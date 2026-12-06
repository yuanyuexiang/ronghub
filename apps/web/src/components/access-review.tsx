"use client";

import { useEffect, useState, type ReactNode } from "react";
import { FileText } from "lucide-react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { ApplicationEvidencePanel, sourceLabel } from "./application-evidence-panel";
import { stationTypes } from "./station-map-types";

type Detail = ApiSchemas["StationApplicationDetail"];
type Content = ApiSchemas["ReviewContent"];
type Material = ApiSchemas["EvidenceMaterial"];

/** What the reviewer decides on: the latest submission as frozen, or the draft's current content. */
type Evidence = {
  content: Content;
  categories: Record<string, string>;
  download: (material: Material) => string;
  archive: string;
};

export type Decision = "approve" | "reject";

const pageTitles: Record<string, string> = {
  access: "接入审核",
  acceptance: "竣工验收",
  commission: "投运审核",
  decommission: "核销审核",
  change: "接入变更审核",
};
const dialogTitles: Record<string, string> = {
  access: "接入场站审核",
  acceptance: "竣工验收",
  commission: "投运审核",
  decommission: "核销审核",
  change: "接入变更审核",
};
const statusLabels: Record<string, [string, string]> = {
  draft: ["草稿", "muted"],
  submitted: ["待审核", "amber"],
  approved: ["已通过", "green"],
  rejected: ["已驳回", "red"],
  withdrawn: ["已撤回", "muted"],
};
const historyLabels: Record<string, string> = {
  create: "创建申请",
  edit: "编辑申请",
  material_category: "材料分类更新",
  submit: "提交审核",
  withdraw: "撤回申请",
  approve: "审核通过",
  reject: "审核驳回",
};
const equipmentTypes: Record<string, string> = {
  dc: "直流设备",
  ac: "交流设备",
  ac_dc: "交直流一体设备",
  wireless: "无线设备",
  ordered: "有序设备",
  v2g: "V2G设备",
  other: "其他设备",
};
const photoCategories = new Set(["site_layout_photos", "site_photos"]);
const clock = (value: string | null | undefined) =>
  value
    ? new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "—";
const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value : null;

async function loadEvidence(applicationId: number, signal: AbortSignal): Promise<Evidence> {
  const [context, submissions] = await Promise.all([
    typedApi.GET("/api/v1/applications/{application_id}/review-context", {
      params: { path: { application_id: applicationId } },
      signal,
      cache: "no-store",
    }),
    typedApi.GET("/api/v1/applications/{application_id}/submissions", {
      params: { path: { application_id: applicationId }, query: { page: 1, page_size: 1 } },
      signal,
      cache: "no-store",
    }),
  ]);
  if (!context.data) throw new Error(apiError(context.error, "送审资料读取失败"));
  const categories = context.data.category_options;
  const latest = submissions.data?.items[0];
  if (latest) {
    const snapshot = await typedApi.GET(
      "/api/v1/applications/{application_id}/submissions/{submission_id}",
      {
        params: { path: { application_id: applicationId, submission_id: latest.id } },
        signal,
        cache: "no-store",
      },
    );
    if (!snapshot.data) throw new Error(apiError(snapshot.error, "送审版本读取失败"));
    const base = `/api/v1/applications/${applicationId}/submissions/${latest.id}`;
    return {
      content: snapshot.data.content,
      categories,
      download: (m) => `${base}/materials/${m.id}/download`,
      archive: `${base}/archive`,
    };
  }
  return {
    content: context.data.content,
    categories,
    download: (m) => `/api/v1/attachments/${m.id}/download`,
    archive: `/api/v1/applications/${applicationId}/attachments/archive`,
  };
}

function useEvidence(applicationId: number | null, version: number) {
  const [evidence, setEvidence] = useState<Evidence | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (applicationId == null) return;
    const controller = new AbortController();
    setError("");
    loadEvidence(applicationId, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setEvidence(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "送审资料读取失败");
      });
    return () => controller.abort();
  }, [applicationId, version]);
  return { evidence, error };
}

export async function decideApplication(
  csrf: string,
  application: { id: number; version: number },
  action: Decision,
  comment: string,
) {
  const { data, error } = await typedApi.POST("/api/v1/applications/{application_id}/actions", {
    params: { path: { application_id: application.id } },
    headers: { "x-csrf-token": csrf },
    body: { action, version: application.version, comment, review_token: null },
  });
  if (!data) throw new Error(apiError(error, "审核保存失败"));
  return data;
}

/** One row per expected category, then anything filed outside the current list. */
function MaterialList({ evidence }: { evidence: Evidence }) {
  const materials = evidence.content.materials;
  const known = Object.keys(evidence.categories).filter((key) => key !== "other");
  const grouped = known.map((key) => ({
    key,
    name: evidence.categories[key],
    files: materials.filter((m) => m.category === key),
  }));
  const rest = materials.filter((m) => !m.category || !known.includes(m.category));
  if (rest.length) grouped.push({ key: "other", name: "其他材料", files: rest });
  return (
    <section className="review-materials" aria-label="申请材料">
      <div className="review-materials-head">
        <h4>申请材料</h4>
        {materials.length > 0 && (
          <a className="outline export-link" href={evidence.archive}>
            全部下载
          </a>
        )}
      </div>
      <ul>
        {grouped.map((group) => (
          <li key={group.key}>
            <span className="review-material-name">{group.name}</span>
            <span className="review-material-files">
              {group.files.length ? (
                group.files.map((m) => (
                  <span className="review-file" key={m.id}>
                    <FileText aria-hidden />
                    <span title={m.filename}>{m.filename}</span>
                    <a href={evidence.download(m)} aria-label={m.filename}>
                      下载
                    </a>
                  </span>
                ))
              ) : (
                <span className="muted">未上传</span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="review-facts">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function StationPhoto({ evidence }: { evidence: Evidence }) {
  const [failed, setFailed] = useState(false);
  const photo = evidence.content.materials.find(
    (m) =>
      m.category &&
      photoCategories.has(m.category) &&
      ["image/png", "image/jpeg"].includes(m.content_type),
  );
  if (!photo || failed) return <span className="muted">暂无站点照片</span>;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="review-photo"
      src={evidence.download(photo)}
      alt="站点照片"
      onError={() => setFailed(true)}
    />
  );
}

function Equipment({ items }: { items: Content["equipment"] }) {
  if (items == null)
    return <p className="muted">此送审版本未归档设备明细。</p>;
  if (!items.length) return <p className="muted">送审时场站无设备记录。</p>;
  return (
    <div className="review-equipment">
      {items.map((item) => (
        <article key={item.id} className="record-table-frame" aria-label={`设备 ${item.external_id}`}>
          <header>
            <span>设备编码：{item.external_id}</span>
            <span className="review-tag">
              [{(item.equipment_type && equipmentTypes[item.equipment_type]) || "类型未提供"}]
            </span>
            <span className="review-tag">[{item.power_kw}kW]</span>
            <span className="review-equipment-name">设备名称：{item.name}</span>
          </header>
          <table className="fit-table">
            <thead>
              <tr>
                <th>序号</th>
                <th>终端编码</th>
                <th>终端名称</th>
                <th>接口类型</th>
              </tr>
            </thead>
            <tbody>
              {item.connectors.map((connector, index) => (
                <tr key={connector.id}>
                  <td>{index + 1}</td>
                  <td>{connector.external_id}</td>
                  <td>{connector.name || "—"}</td>
                  <td>{connector.interface_type || "—"}</td>
                </tr>
              ))}
              {!item.connectors.length && (
                <tr>
                  <td colSpan={4} className="muted">
                    暂无终端
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </article>
      ))}
    </div>
  );
}

/** Prototype 接入场站审核 / 竣工验收 dialogs: a required result, then a remark. */
export function ReviewDialog({
  title,
  resultLabel = "审核结果",
  busy,
  ready = true,
  error,
  children,
  onCancel,
  onSave,
}: {
  title: string;
  resultLabel?: string;
  busy: boolean;
  ready?: boolean;
  error?: string;
  children?: ReactNode;
  onCancel: () => void;
  onSave: (action: Decision, comment: string) => void;
}) {
  const [action, setAction] = useState<Decision | null>(null);
  const [comment, setComment] = useState("");
  const [problem, setProblem] = useState("");
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [busy, onCancel]);
  return (
    <div className="modal-backdrop" role="presentation">
      <form
        className={`modal registration-dialog review-dialog${children ? " wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(event) => {
          event.preventDefault();
          if (!action) return setProblem(`请选择${resultLabel}`);
          if (action === "reject" && !comment.trim())
            return setProblem("驳回时请填写备注，说明驳回原因");
          setProblem("");
          onSave(action, comment.trim());
        }}
      >
        <h3>{title}</h3>
        {children}
        <fieldset>
          <legend className="required">{resultLabel}</legend>
          <label>
            <input
              type="radio"
              name="application-review-result"
              checked={action === "approve"}
              onChange={() => setAction("approve")}
            />
            通过
          </label>
          <label>
            <input
              type="radio"
              name="application-review-result"
              checked={action === "reject"}
              onChange={() => setAction("reject")}
            />
            驳回
          </label>
        </fieldset>
        <label>
          {action === "reject" ? <span className="required">备注</span> : "备注"}
          <textarea
            aria-label="审核备注"
            placeholder={
              action === "reject" ? "请输入驳回原因，企业据此修改后重新提交" : "请输入备注信息"
            }
            value={comment}
            maxLength={2000}
            onChange={(e) => setComment(e.target.value)}
          />
        </label>
        {(problem || error) && (
          <p role="alert" className="error">
            {problem || error}
          </p>
        )}
        <div className="action-row">
          <button type="button" className="outline" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button className="primary" disabled={busy || !ready}>
            {busy ? "正在保存…" : "保存"}
          </button>
        </div>
      </form>
    </div>
  );
}

/**
 * Prototype ODCdMnxE- (电站接入审核): what the operator submitted, laid out as station,
 * contact, supply and equipment blocks with the material list beside the station facts.
 * Version history and source notes stay available in the folded 办理记录.
 */
export function AccessReview({
  detail,
  canDecide,
  busy,
  onClose,
  onDecide,
}: {
  detail: Detail;
  canDecide: boolean;
  busy: boolean;
  onClose: () => void;
  onDecide: (action: Decision, comment: string) => Promise<string | null>;
}) {
  const { evidence, error } = useEvidence(detail.id, detail.version);
  const [dialog, setDialog] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const profile = evidence?.content.source_profile;
  const facilities = profile?.facilities;
  const payload = evidence?.content.payload ?? detail.payload;
  const contact = (payload.contact ?? null) as { name?: string | null; phone?: string | null } | null;
  const [status, tone] = statusLabels[detail.status] ?? [detail.status, "muted"];
  const note = text(payload.note);
  const changes = [
    text(payload.name) && ["拟变更名称", text(payload.name)],
    text(payload.address) && ["拟变更地址", text(payload.address)],
  ].filter(Boolean) as [string, string][];
  const decidable = canDecide && detail.status === "submitted";
  return (
    <div className="access-review">
      <div className="access-review-head">
        <div>
          <h2>{pageTitles[detail.kind] ?? "申请审核"}</h2>
          <p>
            APP-{detail.id} · {detail.station_name} · {detail.operator_name}
            <em className={tone}>{status}</em>
            {detail.last_submitted_at && (
              <small>提交时间 {clock(detail.last_submitted_at)}</small>
            )}
          </p>
        </div>
        <div className="action-row">
          <button type="button" className="outline" disabled={busy} onClick={onClose}>
            返回
          </button>
          {decidable && (
            <button
              type="button"
              className="primary"
              disabled={busy || !evidence}
              onClick={() => {
                setDialogError("");
                setDialog(true);
              }}
            >
              审核
            </button>
          )}
        </div>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!evidence && !error && (
        <p className="empty" role="status">
          正在读取送审资料…
        </p>
      )}
      {evidence && (
        <>
          {(note || changes.length > 0) && (
            <section className="review-block" aria-label="申请内容">
              <h3>申请内容</h3>
              <Facts
                rows={[
                  ...changes,
                  ...(note ? ([["申请说明", note]] as [string, string][]) : []),
                ]}
              />
            </section>
          )}
          <section className="review-block" aria-label="场站信息（平台推送）">
            <h3>场站信息（平台推送）</h3>
            <div className="review-station">
              {profile ? (
                <Facts
                  rows={[
                    ["场站名称", profile.station_name],
                    ["场站编码", profile.external_id],
                    ["区域", profile.district || "—"],
                    [
                      "经纬度",
                      profile.longitude == null || profile.latitude == null
                        ? "未提供"
                        : `E ${profile.longitude} , N ${profile.latitude}`,
                    ],
                    ["场站种类", stationTypes[profile.station_type] || profile.station_type],
                    ["详细地址", profile.address || "—"],
                    ["场站类型", sourceLabel(profile.usage_type)],
                    [
                      "车位数量",
                      facilities?.parking_spaces == null ? "未提供" : String(facilities.parking_spaces),
                    ],
                    ["建设场所", sourceLabel(profile.construction_site)],
                    ["站点照片", <StationPhoto key="photo" evidence={evidence} />],
                  ]}
                />
              ) : (
                <p className="muted">当前岗位未获场站资料读取权限。</p>
              )}
              <MaterialList evidence={evidence} />
            </div>
          </section>
          <section className="review-block" aria-label="联系人信息（平台推送）">
            <h3>联系人信息（平台推送）</h3>
            <Facts
              rows={[
                ["联系人", contact?.name || "未填写"],
                ["联系方式", contact?.phone || "未填写"],
              ]}
            />
          </section>
          <section className="review-block" aria-label="供电信息（平台推送）">
            <h3>供电信息（平台推送）</h3>
            {profile && facilities ? (
              <Facts
                rows={[
                  [
                    "是否独立报装",
                    facilities.independent_connection == null
                      ? "未提供"
                      : facilities.independent_connection
                        ? "是"
                        : "否",
                  ],
                  ["站点额定总功率", `${profile.power_kw} kW`],
                  ["电费类型", sourceLabel(facilities.electricity_tariff)],
                  [
                    "报装电源容量",
                    facilities.supply_capacity == null
                      ? "未提供"
                      : `${facilities.supply_capacity}${
                          facilities.supply_capacity_unit === "unknown"
                            ? ""
                            : ` ${facilities.supply_capacity_unit}`
                        }`,
                  ],
                  ["供电类型", sourceLabel(facilities.supply_type)],
                ]}
              />
            ) : (
              <p className="muted">当前岗位未获场站资料读取权限。</p>
            )}
          </section>
          {profile && (
            <section className="review-block" aria-label="设备信息">
              <h3>设备信息</h3>
              <Equipment items={evidence.content.equipment} />
            </section>
          )}
        </>
      )}
      <details
        className="review-history"
        onToggle={(event) => setHistoryOpen((event.target as HTMLDetailsElement).open)}
      >
        <summary>办理记录（{detail.history?.length ?? 0}）</summary>
        <ol className="review-timeline">
          {(detail.history ?? []).map((item, index) => (
            <li key={index}>
              <b>{historyLabels[item.action] ?? item.action}</b>
              <small>{clock(item.created_at)}</small>
              {item.comment && <p>{item.comment}</p>}
            </li>
          ))}
        </ol>
        {historyOpen && (
          <ApplicationEvidencePanel
            applicationId={detail.id}
            version={detail.version}
            status={detail.status}
            revision={0}
            onReview={ignoreReview}
          />
        )}
      </details>
      {dialog && (
        <ReviewDialog
          title={dialogTitles[detail.kind] ?? "申请审核"}
          resultLabel={detail.kind === "acceptance" ? "验收结果" : "审核结果"}
          busy={busy}
          error={dialogError}
          onCancel={() => setDialog(false)}
          onSave={async (action, comment) => {
            const failure = await onDecide(action, comment);
            if (failure) setDialogError(failure);
            else setDialog(false);
          }}
        />
      )}
    </div>
  );
}

const ignoreReview = () => undefined;

/**
 * Prototype Vs68hP1nx 竣工验收 dialog, opened from the station row: the pending acceptance
 * application's materials with per-item and full downloads, then 验收结果 and 备注.
 */
export function AcceptanceReviewDialog({
  stationId,
  stationName,
  csrf,
  onClose,
  onDone,
}: {
  stationId: number;
  stationName: string;
  csrf: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [target, setTarget] = useState<{ id: number; version: number } | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    typedApi
      .GET("/api/v1/applications", {
        params: {
          query: { station_id: stationId, kind: "acceptance", status: "submitted", page_size: 1 },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        const found = data?.items[0];
        if (!found) throw new Error(apiError(error, "该场站没有待审核的竣工验收申请"));
        setTarget({ id: found.id, version: found.version });
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setProblem(e instanceof Error ? e.message : "竣工验收申请读取失败");
      });
    return () => controller.abort();
  }, [stationId]);
  const { evidence, error } = useEvidence(target?.id ?? null, target?.version ?? 0);
  return (
    <ReviewDialog
      title="竣工验收"
      resultLabel="验收结果"
      busy={busy}
      ready={Boolean(evidence && target)}
      error={problem || error}
      onCancel={onClose}
      onSave={async (action, comment) => {
        if (!target) return;
        setBusy(true);
        setProblem("");
        try {
          await decideApplication(csrf, target, action, comment);
          onDone();
        } catch (e) {
          setProblem(e instanceof Error ? e.message : "验收保存失败");
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="muted review-dialog-station">{stationName}</p>
      {evidence ? (
        <MaterialList evidence={evidence} />
      ) : (
        !problem && !error && <p role="status">正在读取验收材料…</p>
      )}
    </ReviewDialog>
  );
}
