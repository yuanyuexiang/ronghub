"use client";

import { useState, type ReactNode } from "react";
import type { ApiSchemas } from "../lib/typed-api";
import { FilePicker } from "./ui/file-picker";
import { ConfirmDialog } from "./list-kit";
import { RichEditor } from "./rich-editor";
import { RichContent, type RichDocument } from "./rich-document";

type Detail = ApiSchemas["HazardDetail"];
export type HazardReply = {
  comment: string;
  document: RichDocument | null;
  name: string;
  phone: string;
  performed: string;
};

const progress: Record<string, [string, string]> = {
  not_started: ["未开始", "muted"],
  in_progress: ["整改中", "amber"],
  completed: ["已完成", "green"],
};
const actionName: Record<string, string> = {
  publish: "登记发布",
  start: "开始整改",
  reply: "整改反馈",
  close: "关闭跟踪",
};
const clock = (value: string | null | undefined) =>
  value
    ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })
    : "—";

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

/**
 * Prototype 82Woe8nFh / AYqwepxNy (督办详情): 隐患信息 and 隐患跟踪, read-only. The
 * enterprise's 整改反馈 opens beside the record (42I-QEKz9); the regulator closes in a dialog.
 */
export function HazardDetailView({
  detail,
  role,
  busy,
  canReply,
  canMaterials,
  canClose,
  replyOpen,
  reply,
  images,
  onReplyChange,
  onBack,
  onOpenReply,
  onCancelReply,
  onStart,
  onSubmitReply,
  onUpload,
  onRemove,
  onCloseCase,
}: {
  detail: Detail;
  role: string;
  busy: boolean;
  canReply: boolean;
  canMaterials: boolean;
  canClose: boolean;
  replyOpen: boolean;
  reply: HazardReply;
  images: { id: number; url: string; label: string }[];
  onReplyChange: (next: Partial<HazardReply>) => void;
  onBack: () => void;
  onOpenReply: () => void;
  onCancelReply: () => void;
  onStart: () => void;
  onSubmitReply: () => void;
  onUpload: (file: File) => void;
  onRemove: (id: number) => void;
  onCloseCase: (reason: string) => Promise<boolean>;
}) {
  const [closing, setClosing] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState("");
  const tracking = detail.status === "tracking";
  const canAct = role === "operator" && tracking && (canReply || canMaterials);
  const latestIndex = detail.history.map((h) => h.action).lastIndexOf("reply");
  const latest = latestIndex >= 0 ? detail.history[latestIndex] : null;
  const closed = [...detail.history].reverse().find((h) => h.action === "close");
  const evidence = latest ? detail.materials.filter((m) => m.action_id === latest.id) : [];
  const pending = detail.materials.filter((m) => m.action_id === null);
  const [stage, stageTone] = progress[detail.progress] ?? [detail.progress, "muted"];
  const alerted = tracking && detail.overdue;
  const file = (id: number) => `/api/v1/hazards/${detail.id}/attachments/${id}/download`;
  return (
    <section
      className={`hazard-detail record-detail business-record-detail inspection-detail${replyOpen ? " with-side" : ""}`}
      aria-label="隐患督办详情"
    >
      <div className="panel-title">
        <div className="detail-heading">
          <h2>{detail.title}</h2>
          <p>
            HAZ-{detail.id}
            <em className={alerted ? "red" : tracking ? "amber" : "muted"}>
              {alerted ? "已告警" : tracking ? "跟踪中" : "已关闭"}
            </em>
          </p>
        </div>
        <div className="action-row view-heading-actions">
          <button type="button" className="outline" aria-label="返回督办列表" disabled={busy} onClick={onBack}>
            返回
          </button>
          {canAct && !replyOpen && (
            <button type="button" className="primary" disabled={busy} onClick={onOpenReply}>
              整改
            </button>
          )}
          {role === "regulator" && canClose && tracking && (
            <button
              type="button"
              className="outline danger"
              disabled={busy}
              onClick={() => setClosing(true)}
            >
              关闭督办
            </button>
          )}
        </div>
      </div>
      <div className="inspection-detail-body">
        <div className="inspection-detail-main">
          <section className="review-block" aria-label="隐患信息">
            <h3>隐患信息</h3>
            <Facts
              rows={[
                ["隐患名称", detail.title],
                ...(role === "regulator"
                  ? ([["目标运营商", detail.operator_name]] as [string, string][])
                  : []),
                ["隐患站点", detail.station_name],
                ["隐患分级", detail.severity === "major" ? "重大（挂牌督办）" : "一般"],
                ["整改期限", clock(detail.due_at)],
                ["登记时间", clock(detail.created_at)],
              ]}
            />
            <div className="review-rich hazard-description">
              <h4>隐患说明</h4>
              <RichContent
                document={detail.rich_document}
                body={detail.description}
                articleId={0}
                manage={false}
              />
            </div>
          </section>
          <section className="review-block" aria-label="隐患跟踪">
            <h3>隐患跟踪</h3>
            <Facts
              rows={[
                [
                  "跟踪状态",
                  <em key="state" className={alerted ? "red" : tracking ? "amber" : "muted"}>
                    {alerted ? "已告警" : tracking ? "跟踪中" : "已关闭"}
                  </em>,
                ],
                ["整改进度", <em key="stage" className={stageTone}>{stage}</em>],
                ["联系人", latest?.contact?.name || "—"],
                ["联系方式", latest?.contact?.phone || "—"],
                ["完成时间", latest?.performed_at ? clock(latest.performed_at) : "—"],
                [
                  "整改反馈",
                  latest ? (
                    <div className="review-rich" key="reply">
                      <RichContent
                        document={latest.rich_document}
                        body={latest.comment}
                        articleId={0}
                        manage={false}
                        imageSource={(id) =>
                          evidence.some((m) => m.id === id) ? file(id) : undefined
                        }
                      />
                    </div>
                  ) : (
                    "企业尚未提交整改反馈"
                  ),
                ],
                [
                  "证明材料",
                  evidence.length ? (
                    <span className="material-links" key="files">
                      {evidence.map((m) => (
                        <a key={m.id} href={file(m.id)} target="_blank" rel="noopener noreferrer">
                          {m.filename}
                        </a>
                      ))}
                    </span>
                  ) : (
                    "—"
                  ),
                ],
                ...(closed
                  ? ([
                      ["关闭时间", clock(detail.closed_at)],
                      ["关闭依据", closed.comment || "—"],
                    ] as [string, string][])
                  : []),
              ]}
            />
          </section>
          <details className="review-history">
            <summary>办理记录（{detail.history.length}）</summary>
            <ol className="review-timeline">
              {detail.history.map((item) => (
                <li key={item.id}>
                  <b>{actionName[item.action] ?? item.action}</b>
                  <small>{clock(item.created_at)}</small>
                  {item.comment && item.action !== "publish" && <p>{item.comment}</p>}
                </li>
              ))}
            </ol>
          </details>
        </div>
        {replyOpen && canAct && (
          <section className="inspection-side" aria-label="整改反馈">
            <header>
              <h3>整改反馈</h3>
            </header>
            {canReply && detail.progress === "not_started" && (
              <p className="hazard-start">
                <span className="muted">尚未开始整改。</span>
                <button type="button" className="outline" disabled={busy} onClick={onStart}>
                  确认开始整改
                </button>
              </p>
            )}
            {canReply && (
              <fieldset className="inspection-execution" disabled={busy}>
                <label>
                  <span className="required">联系人</span>
                  <input
                    aria-label="督办执行联系人"
                    value={reply.name}
                    maxLength={100}
                    onChange={(e) => onReplyChange({ name: e.target.value })}
                  />
                </label>
                <label>
                  <span className="required">联系方式</span>
                  <input
                    aria-label="督办执行联系方式"
                    value={reply.phone}
                    maxLength={80}
                    onChange={(e) => onReplyChange({ phone: e.target.value })}
                  />
                </label>
                <label>
                  <span className="required">完成时间</span>
                  <input
                    aria-label="督办完成时间"
                    type="datetime-local"
                    value={reply.performed}
                    onChange={(e) => onReplyChange({ performed: e.target.value })}
                  />
                </label>
              </fieldset>
            )}
            {canReply && (
              <div className="inspection-side-field">
                <span className="required">整改结果</span>
                <RichEditor
                  label="督办整改结果"
                  document={reply.document}
                  body={reply.comment}
                  articleId={null}
                  images={images}
                  imageHelp="可插入下方已上传的图片；保存后随整改反馈留存。"
                  disabled={busy}
                  onChange={(value, plain) => onReplyChange({ document: value, comment: plain })}
                />
              </div>
            )}
            <div className="inspection-side-field">
              <span className={canReply ? "required" : undefined}>证明材料</span>
              <div className="materials bare" aria-label="督办证明材料" role="group">
                {pending.map((item) => (
                  <div className="material-row" key={item.id}>
                    <a href={file(item.id)} target="_blank" rel="noopener noreferrer">
                      {item.filename}
                    </a>
                    {canMaterials && (
                      <button
                        type="button"
                        className="link-cell danger"
                        aria-label={`删除督办材料 ${item.filename}`}
                        disabled={busy}
                        onClick={() => onRemove(item.id)}
                      >
                        删除
                      </button>
                    )}
                  </div>
                ))}
                {!pending.length && <p className="muted">尚未上传证明材料</p>}
                {canMaterials && (
                  <label className="hazard-upload">
                    <span className="muted">PNG、JPG、PDF，单份 5MiB，最多 30 份</span>
                    <FilePicker
                      type="file"
                      aria-label="上传督办证明材料"
                      accept=".png,.jpg,.jpeg,.pdf"
                      disabled={busy}
                      onChange={(event) => {
                        const picked = event.target.files?.[0];
                        event.target.value = "";
                        if (picked) onUpload(picked);
                      }}
                    />
                  </label>
                )}
              </div>
            </div>
            <div className="action-row">
              <button type="button" className="outline" disabled={busy} onClick={onCancelReply}>
                {canReply ? "取消" : "关闭"}
              </button>
              {canReply && (
                <button
                  type="button"
                  className="primary"
                  disabled={
                    busy ||
                    !reply.name.trim() ||
                    !reply.phone.trim() ||
                    !reply.performed ||
                    !reply.comment.trim() ||
                    pending.length === 0
                  }
                  onClick={onSubmitReply}
                >
                  保存
                </button>
              )}
            </div>
          </section>
        )}
      </div>
      {closing && (
        <ConfirmDialog
          title="关闭督办"
          message="关闭后，不再进行跟踪告警，请确认？"
          busy={busy}
          onCancel={() => {
            setClosing(false);
            setReason("");
            setReasonError("");
          }}
          onConfirm={async () => {
            if (!reason.trim()) {
              setReasonError("请填写关闭依据");
              return;
            }
            setReasonError("");
            if (await onCloseCase(reason.trim())) {
              setClosing(false);
              setReason("");
            }
          }}
        >
          <label className="confirm-field">
            关闭依据
            <textarea
              aria-label="督办关闭依据"
              value={reason}
              maxLength={4000}
              placeholder="请填写关闭依据（必填）；关闭不代表企业已完成整改"
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          {reasonError && (
            <p className="error" role="alert">
              {reasonError}
            </p>
          )}
        </ConfirmDialog>
      )}
    </section>
  );
}
