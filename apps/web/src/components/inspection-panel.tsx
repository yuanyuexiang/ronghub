"use client";
import { useBusinessView, useInboxTarget } from "./business-view-context";
import {
  useWorkspaceLeave,
  type LeaveGuardRegistrar,
} from "./business-workspace";
import { useRecordFocus } from "./use-record-focus";
import {
  useBusinessQueue,
  loadInspectionQueue,
  QueuePagination,
} from "./business-queue";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability } from "./permissions";
import { StationPicker } from "./station-picker";
import { useCallback, useEffect, useState } from "react";
import { RichEditor } from "./rich-editor";
import type { RichDocument } from "./rich-document";
import { InspectionExport } from "./inspection-export";
import { InspectionDrafts, InspectionTaskForm } from "./inspection-task-form";
import { InspectionDetail } from "./inspection-detail";
import { QueryBar, RowLink, TableToolbar } from "./list-kit";
const stamp = (value: string) =>
  new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
type Task = ApiSchemas["InspectionDetailResponse"];
const states: Record<string, string> = {
  assigned: "待整改",
  replied: "待复核",
  returned: "退回补充",
  closed: "已关闭",
};
export function InspectionPanel({
  role,
  csrf,
  registerLeaveGuard,
}: {
  role: string;
  csrf: string;
  registerLeaveGuard?: LeaveGuardRegistrar;
}) {
  const canAssign = useCapability("inspections.assign");
  const canMaterials = useCapability("inspections.materials");
  const canReply = useCapability("inspections.reply");
  const canReturn = useCapability("inspections.return");
  const canClose = useCapability("inspections.close");
  const queue = useBusinessQueue(loadInspectionQueue);
  const tasks = queue.rows;
  const [sid, setSid] = useState(""),
    [title, setTitle] = useState(""),
    [description, setDescription] = useState(""),
    [requirementDocument, setRequirementDocument] =
      useState<RichDocument | null>(null),
    [commentDocument, setCommentDocument] = useState<RichDocument | null>(null),
    [contactName, setContactName] = useState(""),
    [contactPhone, setContactPhone] = useState(""),
    [performedAt, setPerformedAt] = useState(""),
    [images, setImages] = useState<
      { id: number; url: string; label: string }[]
    >([]),
    [severity, setSeverity] = useState("normal"),
    [due, setDue] = useState(""),
    [detail, setDetail] = useState<Task | null>(null),
    [comment, setComment] = useState(""),
    [busy, setBusy] = useState(false),
    [materialBusy, setMaterialBusy] = useState(false),
    [error, setError] = useState("");
  const [view, setView] = useBusinessView("tasks");
  // Prototype TfiUbrD0_: 执行 opens the 执行反馈 panel; mXzk 复核 is a dialog for regulators.
  const [replyOpen, setReplyOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [taskOrigin, setTaskOrigin] = useState("tasks");
  const [planDirty, setPlanDirty] = useState(false);
  const [planBusy, setPlanBusy] = useState(false);
  // 新增 opens a blank form; 编辑 on a draft reopens it (prototype 3LqHbqAob).
  const [editingPlan, setEditingPlan] = useState<{ id: number | null; key: number }>({
    id: null,
    key: 0,
  });
  const [draftRevision, setDraftRevision] = useState(0);
  const [published, setPublished] = useState("");
  const [operators, setOperators] = useState<{ id: number; name: string }[] | null>(null);
  useEffect(() => {
    if (role !== "regulator") return;
    const controller = new AbortController();
    (async () => {
      const listed = await typedApi.GET("/api/v1/operators", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (listed.data) return listed.data.items;
      if (!canAssign) return null;
      const tree = await typedApi.GET("/api/v1/inspection-plans/operators", {
        cache: "no-store",
        signal: controller.signal,
      });
      return tree.data?.items ?? null;
    })()
      .then((items) => {
        if (!controller.signal.aborted) setOperators(items);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [role, canAssign]);
  const markPlanDirty = useCallback((value: boolean) => setPlanDirty(value), []);
  const markPlanBusy = useCallback((value: boolean) => setPlanBusy(value), []);
  function openForm(id: number | null) {
    setPublished("");
    setEditingPlan((old) => ({ id, key: old.key + 1 }));
    setView("create");
  }
  const workspaceRef = useRecordFocus(detail?.id, view);
  const dirty = Boolean(
    comment.trim() ||
    contactName.trim() ||
    contactPhone.trim() ||
    performedAt ||
    (view === "quick" &&
      (sid ||
        title.trim() ||
        description.trim() ||
        due ||
        severity !== "normal")) ||
    planDirty,
  );
  const canLeave = useWorkspaceLeave(
    dirty,
    busy || materialBusy || planBusy,
    registerLeaveGuard,
  );
  function resetQuickAssignment() {
    setSid("");
    setTitle("");
    setDescription("");
    setRequirementDocument(null);
    setSeverity("normal");
    setDue("");
  }
  function closeDetail() {
    if (!canLeave()) return;
    setView(taskOrigin);
    setDetail(null);
    setReplyOpen(false);
    setReviewOpen(false);
    setComment("");
    setCommentDocument(null);
    setContactName("");
    setContactPhone("");
    setPerformedAt("");
  }
  function read<T>(result: { data?: T; error?: unknown }): T {
    if (result.data === undefined)
      throw new Error(apiError(result.error, "请检查输入内容"));
    return result.data;
  }
  async function readDetail(id: number) {
    return read(
      await typedApi.GET("/api/v1/inspections/{task_id}", {
        cache: "no-store",
        params: { path: { task_id: id } },
      }),
    );
  }
  async function load() {
    await queue.reload();
  }
  async function run(fn: () => Promise<void>) {
    if (busy || materialBusy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  useInboxTarget("inspection", (id) => {
    void run(async () => {
      setTaskOrigin("tasks");
      setDetail(await readDetail(id));
    });
  });
  async function act(action: string, review?: string) {
    if (!detail || busy || materialBusy) return;
    await run(async () => {
      read(
        await typedApi.POST("/api/v1/inspections/{task_id}/actions", {
          headers: { "x-csrf-token": csrf },
          params: { path: { task_id: detail.id } },
          body: {
            action,
            version: detail.version,
            comment: review ?? comment,
            rich_document: review === undefined ? commentDocument : null,
            ...(action === "reply"
              ? {
                  contact:
                    contactName.trim() || contactPhone.trim()
                      ? { name: contactName, phone: contactPhone }
                      : null,
                  performed_at: performedAt
                    ? new Date(performedAt).toISOString()
                    : null,
                }
              : {}),
          },
        }),
      );
      await load();
      setDetail(await readDetail(detail.id));
      setComment("");
      setCommentDocument(null);
      setContactName("");
      setContactPhone("");
      setPerformedAt("");
      setReplyOpen(false);
      setReviewOpen(false);
    });
  }
  function closeReply() {
    if (
      (comment.trim() || contactName.trim() || contactPhone.trim() || performedAt) &&
      !window.confirm("执行反馈尚未保存，确定关闭？")
    )
      return;
    setComment("");
    setCommentDocument(null);
    setContactName("");
    setContactPhone("");
    setPerformedAt("");
    setReplyOpen(false);
  }
  return (
    <section className="business-stack safety-workspace" ref={workspaceRef}>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="record-pane record-pane-group" hidden={!!detail}>
        <div className="record-pane" hidden={view !== "create"}>
          {canAssign && role === "regulator" && view === "create" && (
            <InspectionTaskForm
              key={editingPlan.key}
              csrf={csrf}
              planId={editingPlan.id}
              parentBusy={busy || materialBusy}
              onDirty={markPlanDirty}
              onBusy={markPlanBusy}
              onBack={() => {
                if (!canLeave()) return;
                setPlanDirty(false);
                setDraftRevision((n) => n + 1);
                setView("tasks");
              }}
              onSaved={() => setDraftRevision((n) => n + 1)}
              onPublished={(count) => {
                setPlanDirty(false);
                setDraftRevision((n) => n + 1);
                setPublished(`已下发 ${count} 条巡检任务`);
                setView("tasks");
                queue.reset();
              }}
            />
          )}
        </div>
        <div className="record-pane" hidden={view !== "quick"}>
          {canAssign && role === "regulator" && (
            <section className="panel">
              <div className="panel-title">
                <h2>单站快捷下发</h2>
                <button
                  type="button"
                  className="outline"
                  onClick={() => {
                    if (!canLeave()) return;
                    resetQuickAssignment();
                    setView("tasks");
                  }}
                >
                  返回任务列表
                </button>
              </div>
              <form
                className="business-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  run(async () => {
                    const task = read(
                      await typedApi.POST("/api/v1/inspections", {
                        headers: { "x-csrf-token": csrf },
                        body: {
                          station_id: Number(sid),
                          title,
                          description,
                          rich_document: requirementDocument,
                          severity,
                          due_at: new Date(due).toISOString(),
                        },
                      }),
                    );
                    queue.reset();
                    setTaskOrigin("tasks");
                    setDetail(await readDetail(task.id));
                    resetQuickAssignment();
                  });
                }}
              >
                <StationPicker
                  label="巡检场站"
                  value={sid}
                  onChange={setSid}
                  kind="inspection"
                />
                <label>
                  任务标题
                  <input
                    aria-label="巡检标题"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    maxLength={150}
                    required
                  />
                </label>
                <label>
                  隐患等级
                  <select
                    value={severity}
                    onChange={(e) => setSeverity(e.target.value)}
                  >
                    <option value="normal">一般巡检</option>
                    <option value="major">重大隐患巡检</option>
                  </select>
                </label>
                <label>
                  整改期限（本地时间）
                  <input
                    aria-label="巡检期限"
                    type="datetime-local"
                    value={due}
                    onChange={(e) => setDue(e.target.value)}
                    required
                  />
                </label>
                <div className="inspection-requirement-editor">
                  <p>任务要求（可读内容最多4000字）</p>
                  <RichEditor
                    document={requirementDocument}
                    body={description}
                    articleId={null}
                    images={[]}
                    label="巡检要求"
                    imageHelp="任务要求暂不嵌入图片，可使用格式化文字、列表或表格。"
                    disabled={busy || materialBusy}
                    onChange={(value, plain) => {
                      setRequirementDocument(value);
                      setDescription(plain);
                    }}
                  />
                </div>
                <button
                  className="outline"
                  disabled={
                    busy ||
                    materialBusy ||
                    !sid ||
                    !title.trim() ||
                    !description.trim() ||
                    description.length > 4000
                  }
                >
                  下发任务
                </button>
              </form>
            </section>
          )}
        </div>
      </div>
      <section className="panel" hidden={!detail && view !== "tasks"}>
        <div className="record-pane record-list" hidden={!!detail || view !== "tasks"}>
          <div className="panel-title">
            <h2>{role === "operator" ? "巡检任务" : "巡检任务管理"}</h2>
          </div>
          <QueryBar
            busy={busy || materialBusy || queue.loading}
            searchLabel="查询巡检记录"
            resetLabel="重置巡检筛选"
            moreLabel="更多筛选"
            onSearch={() => {
              if (busy || materialBusy) return;
              setDetail(null);
              queue.apply();
            }}
            onReset={() => {
              setDetail(null);
              queue.reset();
            }}
            more={
              <>
                <label>
                  任务编号
                  <input
                    aria-label="巡检检索编号"
                    type="number"
                    min="1"
                    value={queue.draft.record_id}
                    onChange={(e) => queue.setDraft({ ...queue.draft, record_id: e.target.value })}
                  />
                </label>
                <label>
                  办理状态
                  <select
                    aria-label="巡检筛选状态"
                    value={queue.draft.status}
                    onChange={(e) => queue.setDraft({ ...queue.draft, status: e.target.value })}
                  >
                    <option value="">全部</option>
                    {Object.entries(states).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  隐患等级
                  <select
                    aria-label="巡检筛选等级"
                    value={queue.draft.kind}
                    onChange={(e) => queue.setDraft({ ...queue.draft, kind: e.target.value })}
                  >
                    <option value="">全部</option>
                    <option value="normal">一般巡检</option>
                    <option value="major">重大隐患</option>
                  </select>
                </label>
                <label>
                  逾期情况
                  <select
                    aria-label="巡检筛选逾期"
                    value={queue.draft.overdue || ""}
                    onChange={(e) => queue.setDraft({ ...queue.draft, overdue: e.target.value })}
                  >
                    <option value="">全部</option>
                    <option value="true">仅逾期</option>
                    <option value="false">非逾期（含已关闭）</option>
                  </select>
                </label>
              </>
            }
          >
            <label>
              任务名称
              <input
                aria-label="巡检检索名称"
                placeholder="任务、场站或企业"
                maxLength={150}
                value={queue.draft.q}
                onChange={(e) => queue.setDraft({ ...queue.draft, q: e.target.value })}
              />
            </label>
            <div className="query-range">
              <span className="query-range-label">创建时间</span>
              <input
                type="date"
                aria-label="巡检创建开始日期"
                value={queue.draft.created_from || ""}
                max={queue.draft.created_to || undefined}
                onChange={(event) =>
                  queue.setDraft({ ...queue.draft, created_from: event.target.value })
                }
              />
              <em>至</em>
              <input
                type="date"
                aria-label="巡检创建结束日期"
                value={queue.draft.created_to || ""}
                min={queue.draft.created_from || undefined}
                onChange={(event) =>
                  queue.setDraft({ ...queue.draft, created_to: event.target.value })
                }
              />
            </div>
            {role === "regulator" && operators && (
              <label>
                目标运营商
                <select
                  aria-label="巡检目标运营商"
                  value={queue.draft.operator_id || ""}
                  onChange={(e) => queue.setDraft({ ...queue.draft, operator_id: e.target.value })}
                >
                  <option value="">全部</option>
                  {operators.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              执行状态
              <select
                aria-label="巡检反馈状态"
                value={queue.draft.execution_state || ""}
                onChange={(event) => {
                  const value = event.target.value;
                  if (
                    value === "" ||
                    value === "reported" ||
                    value === "not_reported" ||
                    value === "unknown"
                  )
                    queue.setDraft({ ...queue.draft, execution_state: value });
                }}
              >
                <option value="">全部</option>
                <option value="not_reported">未执行</option>
                <option value="reported">已执行</option>
                <option value="unknown">历史未留存</option>
              </select>
            </label>
          </QueryBar>
          <TableToolbar>
            {canAssign && role === "regulator" && (
              <button
                type="button"
                className="primary"
                disabled={busy || materialBusy || planBusy}
                onClick={() => openForm(null)}
              >
                新增
              </button>
            )}
            <InspectionExport
              query={queue.query}
              busy={busy || materialBusy || queue.loading || Boolean(queue.error)}
            />
            {canAssign && role === "regulator" && (
              <button
                type="button"
                className="outline"
                disabled={busy || materialBusy || planBusy}
                onClick={() => setView("quick")}
              >
                单站快捷下发
              </button>
            )}
          </TableToolbar>
          {published && (
            <p role="status" className="notice">
              {published}
            </p>
          )}
          {canAssign && role === "regulator" && (
            <InspectionDrafts
              csrf={csrf}
              revision={draftRevision}
              disabled={busy || materialBusy || planBusy}
              onEdit={(id) => openForm(id)}
              onChanged={() => setDraftRevision((n) => n + 1)}
            />
          )}
          {queue.error && (
            <p role="alert" className="error">
              {queue.error}
            </p>
          )}
          {queue.loading && (
            <p role="status" className="empty">
              正在加载巡检任务…
            </p>
          )}
          <div className="table-wrap" role="region" aria-label="巡检任务记录" tabIndex={0}>
            <table aria-label="巡检任务列表" className="fit-table">
              <thead>
                <tr>
                  {[
                    "任务名称",
                    "任务站点",
                    ...(role === "regulator" ? ["目标运营商"] : []),
                    "创建时间",
                    "执行状态",
                    "执行时间",
                    "操作",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tasks.map((t) => (
                  <tr key={t.id}>
                    <td className="mid record-list-key" title={`TASK-${t.id}`}>
                      {t.title}
                    </td>
                    <td className="mid">{t.station_name}</td>
                    {role === "regulator" && <td className="mid">{t.operator_name}</td>}
                    <td className="cell-meta">{stamp(t.created_at)}</td>
                    <td className="nowrap">
                      <em className={t.last_reported_performed_at ? "green" : "amber"}>
                        {t.last_reported_performed_at
                          ? "已执行"
                          : t.execution_state === "not_reported"
                            ? "未执行"
                            : "历史未留存"}
                      </em>
                      {t.overdue && <em className="red">已逾期</em>}
                      <small className="muted">
                        {" "}
                        · {states[t.status]}
                        {t.execution_state === "reported" ? " · 已反馈" : ""}
                      </small>
                    </td>
                    <td>
                      {t.last_reported_performed_at ? stamp(t.last_reported_performed_at) : "—"}
                      {!t.last_reported_performed_at && t.due_at && (
                        <small className="muted">截止 {stamp(t.due_at)}</small>
                      )}
                    </td>
                    <td className="nowrap">
                      <div className="row-links">
                        <RowLink
                          disabled={busy || materialBusy}
                          onClick={() =>
                            run(async () => {
                            setTaskOrigin("tasks");
                            setReplyOpen(false);
                            setDetail(await readDetail(t.id));
                            setComment("");
                            setCommentDocument(null);
                            setContactName("");
                            setContactPhone("");
                            setPerformedAt("");
                          })
                          }
                        >
                          详情
                        </RowLink>
                        {role === "regulator" && canAssign && (
                          <RowLink
                            danger
                            disabled
                            title="已下发的巡检任务不能删除；未提交的草稿可在上方「草稿」中删除"
                            onClick={() => undefined}
                          >
                            删除
                          </RowLink>
                        )}
                        {role === "operator" && (canReply || canMaterials) && (
                          <RowLink
                            disabled={
                              busy || materialBusy || !["assigned", "returned"].includes(t.status)
                            }
                            onClick={() =>
                              run(async () => {
                                setTaskOrigin("tasks");
                                setDetail(await readDetail(t.id));
                                setComment("");
                                setCommentDocument(null);
                                setContactName("");
                                setContactPhone("");
                                setPerformedAt("");
                                setReplyOpen(true);
                              })
                            }
                          >
                            执行
                          </RowLink>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!tasks.length && !queue.loading && !queue.error && (
              <p className="empty">当前条件下没有巡检记录</p>
            )}
          </div>
          <QueuePagination queue={queue} label="巡检" busy={busy || materialBusy} />
        </div>
        {detail && (
          <InspectionDetail
            detail={detail}
            row={tasks.find((task) => task.id === detail.id)}
            role={role}
            csrf={csrf}
            busy={busy}
            materialBusy={materialBusy}
            replyOpen={replyOpen}
            reviewOpen={reviewOpen}
            canReply={canReply}
            canMaterials={canMaterials}
            canReturn={canReturn}
            canClose={canClose}
            error={error}
            reply={{
              comment,
              document: commentDocument,
              contactName,
              contactPhone,
              performedAt,
              images,
            }}
            onReplyChange={(next) => {
              if (next.comment !== undefined) setComment(next.comment);
              if (next.document !== undefined) setCommentDocument(next.document);
              if (next.contactName !== undefined) setContactName(next.contactName);
              if (next.contactPhone !== undefined) setContactPhone(next.contactPhone);
              if (next.performedAt !== undefined) setPerformedAt(next.performedAt);
            }}
            onImages={setImages}
            onMaterialBusy={setMaterialBusy}
            onClose={closeDetail}
            onOpenReply={() => setReplyOpen(true)}
            onCloseReply={closeReply}
            onOpenReview={() => setReviewOpen(true)}
            onCloseReview={() => setReviewOpen(false)}
            onAct={(action, review) => void act(action, review)}
          />
        )}
      </section>
    </section>
  );
}
