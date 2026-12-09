"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { ApiSchemas } from "../lib/typed-api";
import { RichEditor } from "./rich-editor";
import { RichContent, type RichDocument } from "./rich-document";
import { InspectionMaterials } from "./inspection-materials";

type Task = ApiSchemas["InspectionDetailResponse"];
type Row = ApiSchemas["InspectionQueueItem"];
type Reply = {
  comment: string;
  document: RichDocument | null;
  contactName: string;
  contactPhone: string;
  performedAt: string;
  images: { id: number; url: string; label: string }[];
};

const states: Record<string, [string, string]> = {
  assigned: ["待执行", "amber"],
  replied: ["待复核", "amber"],
  returned: ["退回补充", "red"],
  closed: ["已关闭", "green"],
};
const actions: Record<string, string> = {
  assign: "下发任务",
  reply: "执行反馈",
  return: "退回补充",
  close: "复核关闭",
};
const clock = (value: string | null | undefined) =>
  value
    ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })
    : "—";

function Facts({ rows, stacked = false }: { rows: [string, ReactNode][]; stacked?: boolean }) {
  return (
    <dl className={stacked ? "review-facts review-facts--stacked" : "review-facts"}>
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Prototype 巡检复核: the regulator closes the task or returns it with a written reason. */
function ReviewDialog({
  canReturn,
  canClose,
  busy,
  error,
  onCancel,
  onSave,
}: {
  canReturn: boolean;
  canClose: boolean;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onSave: (action: "close" | "return", comment: string) => void;
}) {
  const [action, setAction] = useState<"close" | "return" | null>(
    canClose && !canReturn ? "close" : canReturn && !canClose ? "return" : null,
  );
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
        className="modal registration-dialog review-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="巡检复核"
        onSubmit={(event) => {
          event.preventDefault();
          if (!action) return setProblem("请选择复核结果");
          if (!comment.trim()) return setProblem("请填写复核说明");
          setProblem("");
          onSave(action, comment.trim());
        }}
      >
        <h3>巡检复核</h3>
        <fieldset>
          <legend className="required">复核结果</legend>
          {canClose && (
            <label>
              <input
                type="radio"
                name="inspection-review"
                checked={action === "close"}
                onChange={() => setAction("close")}
              />
              通过并关闭
            </label>
          )}
          {canReturn && (
            <label>
              <input
                type="radio"
                name="inspection-review"
                checked={action === "return"}
                onChange={() => setAction("return")}
              />
              退回补充
            </label>
          )}
        </fieldset>
        <label>
          <span className="required">复核说明</span>
          <textarea
            aria-label="巡检复核说明"
            placeholder={
              action === "return" ? "请说明需要补充的执行内容或材料" : "请输入复核意见"
            }
            value={comment}
            maxLength={4000}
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
          <button className="primary" disabled={busy}>
            {busy ? "正在保存…" : "保存"}
          </button>
        </div>
      </form>
    </div>
  );
}

/**
 * Prototype aofLWhRTK / mp5tGWGpA (巡检详情): 任务信息, 巡检要求 and 巡检执行结果, read-only.
 * The enterprise's 执行反馈 opens beside the record (TfiUbrD0_); history stays folded.
 */
export function InspectionDetail({
  detail,
  row,
  role,
  csrf,
  busy,
  materialBusy,
  replyOpen,
  reviewOpen,
  canReply,
  canMaterials,
  canReturn,
  canClose,
  error,
  reply,
  onReplyChange,
  onImages,
  onMaterialBusy,
  onClose,
  onOpenReply,
  onCloseReply,
  onOpenReview,
  onCloseReview,
  onAct,
}: {
  detail: Task;
  row?: Row;
  role: string;
  csrf: string;
  busy: boolean;
  materialBusy: boolean;
  replyOpen: boolean;
  reviewOpen: boolean;
  canReply: boolean;
  canMaterials: boolean;
  canReturn: boolean;
  canClose: boolean;
  error: string;
  reply: Reply;
  onReplyChange: (next: Partial<Omit<Reply, "images">>) => void;
  onImages: (images: Reply["images"]) => void;
  onMaterialBusy: (busy: boolean) => void;
  onClose: () => void;
  onOpenReply: () => void;
  onCloseReply: () => void;
  onOpenReview: () => void;
  onCloseReview: () => void;
  onAct: (action: string, review?: string) => void;
}) {
  const history = detail.history ?? [];
  const replyIndex = history.map((h) => h.action).lastIndexOf("reply");
  const latest = replyIndex >= 0 ? history[replyIndex] : null;
  const verdict = latest
    ? [...history.slice(replyIndex + 1)].reverse().find((h) => ["return", "close"].includes(h.action))
    : undefined;
  const open = ["assigned", "returned"].includes(detail.status);
  const canExecute = role === "operator" && open && (canReply || canMaterials);
  const canReview = role === "regulator" && detail.status === "replied" && (canReturn || canClose);
  const [state, tone] = states[detail.status] ?? [detail.status, "muted"];
  const attachment = (id: number) => `/api/v1/inspections/${detail.id}/attachments/${id}/download`;
  const locked = busy || materialBusy;
  return (
    <div
      className={`record-detail business-record-detail inspection-detail inspection-task-detail${replyOpen ? " with-side" : ""}`}
      aria-label="巡检任务详情"
    >
      <div className="panel-title">
        <div className="detail-heading">
          <h2>
            TASK-{detail.id} · {detail.title}
          </h2>
          <p>
            <em className={tone}>{state}</em>
          </p>
        </div>
        <div className="action-row view-heading-actions">
          <button
            type="button"
            className="outline"
            aria-label="关闭任务详情"
            disabled={locked}
            onClick={onClose}
          >
            返回
          </button>
          {canExecute && !replyOpen && (
            <button type="button" className="primary" disabled={locked} onClick={onOpenReply}>
              执行
            </button>
          )}
          {canReview && (
            <button type="button" className="primary" disabled={locked} onClick={onOpenReview}>
              复核
            </button>
          )}
        </div>
      </div>
      <div className="inspection-detail-body">
        <div className="inspection-detail-main">
          <section className="review-block" aria-label="任务信息">
            <h3>任务信息</h3>
            <Facts
              rows={[
                ["任务名称", detail.title],
                ["创建时间", clock(detail.created_at)],
                ["任务站点", row?.station_name ?? `场站 #${detail.station_id}`],
                ...(role === "regulator"
                  ? ([["目标运营商", row?.operator_name ?? `#${detail.operator_id}`]] as [string, string][])
                  : []),
                ["执行期限", detail.due_at ? clock(detail.due_at) : "未设置"],
                ...(detail.severity === "major"
                  ? ([["巡检等级", "重大隐患巡检"]] as [string, string][])
                  : []),
              ]}
            />
          </section>
          <section className="review-block" aria-label="任务巡检要求">
            <h3>巡检要求</h3>
            <div className="review-rich">
              <RichContent
                document={detail.rich_document}
                body={detail.description}
                articleId={0}
                manage={false}
                imageSource={() => undefined}
              />
            </div>
          </section>
          <section className="review-block" aria-label="巡检执行结果">
            <h3>巡检执行结果</h3>
            {latest ? (
              <Facts
                stacked
                rows={[
                  ["联系人", latest.contact?.name || "未填报"],
                  ["联系方式", latest.contact?.phone || "未填报"],
                  ["执行时间", latest.performed_at ? clock(latest.performed_at) : "未填报"],
                  [
                    "执行结果",
                    <div className="review-rich" key="result">
                      <RichContent
                        document={latest.rich_document}
                        body={latest.comment}
                        articleId={0}
                        manage={false}
                        imageSource={attachment}
                      />
                    </div>,
                  ],
                  [
                    "证明材料",
                    <InspectionMaterials
                      key={`evidence-${latest.id}`}
                      taskId={detail.id}
                      version={detail.version}
                      csrf={csrf}
                      parentBusy
                      editable={false}
                      onBusy={() => undefined}
                      only={latest.id}
                      title={null}
                    />,
                  ],
                  ["反馈提交", clock(latest.created_at)],
                  ...(verdict
                    ? ([
                        [
                          verdict.action === "return" ? "退回原因" : "复核意见",
                          verdict.comment || "—",
                        ],
                      ] as [string, string][])
                    : []),
                ]}
              />
            ) : (
              <p className="muted">
                {detail.status === "closed" ? "任务已关闭，未留存执行反馈。" : "企业尚未提交执行结果。"}
              </p>
            )}
          </section>
          <details className="review-history">
            <summary>办理记录（{history.length}）</summary>
            <ol className="review-timeline">
              {history.map((item) => (
                <li key={item.id}>
                  <b>{actions[item.action] ?? item.action}</b>
                  <small>{clock(item.created_at)}</small>
                  {item.comment && item.action !== "assign" && <p>{item.comment}</p>}
                </li>
              ))}
            </ol>
          </details>
        </div>
        {replyOpen && canExecute && (
          <section className="inspection-side" aria-label="执行反馈">
            <header>
              <h3>执行反馈</h3>
            </header>
            {canReply && (
              <fieldset className="inspection-execution" disabled={locked}>
                <label>
                  <span className="required">联系人</span>
                  <input
                    aria-label="巡检执行联系人"
                    required
                    value={reply.contactName}
                    maxLength={100}
                    onChange={(e) => onReplyChange({ contactName: e.target.value })}
                  />
                </label>
                <label>
                  <span className="required">联系方式</span>
                  <input
                    aria-label="巡检执行联系方式"
                    required
                    value={reply.contactPhone}
                    maxLength={80}
                    onChange={(e) => onReplyChange({ contactPhone: e.target.value })}
                  />
                </label>
                <label>
                  <span className="required">执行时间</span>
                  <input
                    aria-label="巡检填报执行时间"
                    required
                    type="datetime-local"
                    value={reply.performedAt}
                    onChange={(e) => onReplyChange({ performedAt: e.target.value })}
                  />
                </label>
              </fieldset>
            )}
            {canReply && (
              <div className="inspection-side-field">
                <span className="required">执行结果</span>
                <RichEditor
                  key={`inspection-reply-${detail.id}-${detail.version}`}
                  document={reply.document}
                  body={reply.comment}
                  articleId={null}
                  images={reply.images}
                  label="巡检处理说明"
                  imageHelp="可插入下方已上传的图片；保存后随执行反馈留存。"
                  disabled={locked}
                  onChange={(value, plain) => onReplyChange({ document: value, comment: plain })}
                />
              </div>
            )}
            <div className="inspection-side-field">
              <span className={canReply ? "required" : undefined}>证明材料</span>
              <InspectionMaterials
                key={`pending-${detail.id}`}
                taskId={detail.id}
                version={detail.version}
                csrf={csrf}
                parentBusy={busy}
                onBusy={onMaterialBusy}
                onImages={onImages}
                editable={canMaterials}
                only="pending"
                title={null}
              />
            </div>
            <div className="action-row">
              <button type="button" className="outline" disabled={locked} onClick={onCloseReply}>
                {canReply ? "取消" : "关闭"}
              </button>
              {canReply && (
                <button
                  type="button"
                  className="primary"
                  disabled={
                    locked ||
                    !reply.comment.trim() ||
                    reply.comment.length > 4000 ||
                    !reply.contactName.trim() ||
                    !reply.contactPhone.trim() ||
                    !reply.performedAt
                  }
                  onClick={() => onAct("reply")}
                >
                  保存
                </button>
              )}
            </div>
          </section>
        )}
      </div>
      {reviewOpen && canReview && (
        <ReviewDialog
          canReturn={canReturn}
          canClose={canClose}
          busy={busy}
          error={error}
          onCancel={onCloseReview}
          onSave={(action, comment) => onAct(action, comment)}
        />
      )}
    </div>
  );
}
