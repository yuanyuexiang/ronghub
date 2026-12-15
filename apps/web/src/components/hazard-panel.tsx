"use client";
import { useInboxTarget } from "./business-view-context";
import {
  useWorkspaceLeave,
  type LeaveGuardRegistrar,
} from "./business-workspace";
import { useRecordFocus } from "./use-record-focus";
import { ConfirmDialog, Pager, QueryBar, RowLink, TableToolbar } from "./list-kit";
import { useEffect, useRef, useState } from "react";
import type { paths } from "@ronghub/api-schema";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability } from "./permissions";
import { usePageRefresh } from "./page-refresh";
import type { RichDocument } from "./rich-document";
import { HazardCreate } from "./hazard-create";
import { HazardDetailView } from "./hazard-detail";

type Detail = ApiSchemas["HazardDetail"];
type Query = NonNullable<
  paths["/api/v1/hazards"]["get"]["parameters"]["query"]
>;
const emptyQuery: Query = { q: "", status: "", progress: "", severity: "" };
const progressName = {
  not_started: "未开始",
  in_progress: "整改中",
  completed: "企业已填报完成",
};
function clock(value: string | null) {
  return value
    ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })
    : "未留存";
}
async function read<T>(
  request: Promise<{ data?: T; error?: unknown }>,
): Promise<T> {
  const { data, error } = await request;
  if (data === undefined) throw new Error(apiError(error, "隐患督办操作失败"));
  return data;
}

export function HazardPanel({
  role,
  csrf,
  registerLeaveGuard,
}: {
  role: string;
  csrf: string;
  registerLeaveGuard?: LeaveGuardRegistrar;
}) {
  const canCreate = useCapability("hazards.create"),
    canReply = useCapability("hazards.reply"),
    canClose = useCapability("hazards.close"),
    canMaterials = useCapability("hazards.materials"),
    canExport = useCapability("hazards.export");
  const [draft, setDraft] = useState<Query>({ ...emptyQuery }),
    [applied, setApplied] = useState<Query>({ ...emptyQuery }),
    [page, setPage] = useState(1),
    [revision, setRevision] = useState(0);
  const refresh = usePageRefresh();
  const [list, setList] = useState<ApiSchemas["HazardPage"] | null>(null),
    [loading, setLoading] = useState(false),
    [listError, setListError] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const lock = useRef(false),
    detailRequest = useRef<AbortController | null>(null),
    exportRequest = useRef<AbortController | null>(null),
    downloadUrl = useRef<string | null>(null);
  const [exporting, setExporting] = useState(false),
    exportLock = useRef(false);
  const [creating, setCreating] = useState(false);
  const [registrationDirty, setRegistrationDirty] = useState(false);
  // Prototype 42I-QEKz9: 整改 opens the 整改反馈 panel beside the record.
  const [replyOpen, setReplyOpen] = useState(false);
  const [rowClose, setRowClose] = useState<ApiSchemas["HazardSummary"] | null>(null),
    [rowCloseReason, setRowCloseReason] = useState("");
  const [comment, setComment] = useState(""),
    [document, setDocument] = useState<RichDocument | null>(null),
    [name, setName] = useState(""),
    [phone, setPhone] = useState(""),
    [performed, setPerformed] = useState("");
  const dirty = Boolean(
    comment.trim() || name.trim() || phone.trim() || performed,
  );
  const workspaceRef = useRecordFocus(creating ? -1 : detail?.id);
  const canLeave = useWorkspaceLeave(
    dirty || (creating && registrationDirty),
    busy,
    registerLeaveGuard,
  );
  // 刷新数据 also reloads an open record, keeping any unsaved feedback in place.
  const openId = detail?.id;
  const firstRefresh = useRef(refresh);
  useEffect(() => {
    if (openId === undefined || firstRefresh.current === refresh) return;
    firstRefresh.current = refresh;
    const controller = new AbortController();
    typedApi
      .GET("/api/v1/hazards/{case_id}", {
        params: { path: { case_id: openId } },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data }) => {
        if (data && !controller.signal.aborted) setDetail(data);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [refresh, openId]);
  function closeDetail() {
    if (!canLeave()) return;
    detailRequest.current?.abort();
    clearReply();
    setReplyOpen(false);
    setDetail(null);
  }
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setListError("");
    read(
      typedApi.GET("/api/v1/hazards", {
        params: { query: { ...applied, page, page_size: 20 } },
        signal: controller.signal,
        cache: "no-store",
      }),
    )
      .then((value) => {
        if (!controller.signal.aborted) setList(value);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setListError(error instanceof Error ? error.message : "隐患读取失败");
          setList(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [applied, page, revision, refresh]);
  useEffect(
    () => () => {
      detailRequest.current?.abort();
      exportRequest.current?.abort();
      if (downloadUrl.current) URL.revokeObjectURL(downloadUrl.current);
    },
    [],
  );
  function clearReply() {
    setComment("");
    setDocument(null);
    setName("");
    setPhone("");
    setPerformed("");
  }
  async function run(operation: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await operation();
    } catch (error) {
      setError(error instanceof Error ? error.message : "操作失败");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  useInboxTarget("hazard", (id) => { void run(() => open(id)); });
  async function open(id: number, withReply = false) {
    if (busy) return;
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    await run(async () => {
      const value = await read(
        typedApi.GET("/api/v1/hazards/{case_id}", {
          params: { path: { case_id: id } },
          signal: controller.signal,
          cache: "no-store",
        }),
      );
      if (!controller.signal.aborted) {
        setDetail(value);
        clearReply();
        setReplyOpen(withReply);
      }
    });
  }
  async function closeFromRow() {
    const target = rowClose;
    if (!target) return;
    if (!rowCloseReason.trim()) {
      setError("请填写关闭依据");
      return;
    }
    await run(async () => {
      await read(
        typedApi.POST("/api/v1/hazards/{case_id}/actions", {
          headers: { "x-csrf-token": csrf },
          params: { path: { case_id: target.id } },
          body: {
            version: target.version,
            action: "close",
            comment: rowCloseReason.trim(),
            rich_document: null,
          },
        }),
      );
      setRowClose(null);
      setRevision((r) => r + 1);
      setMessage("跟踪已关闭，停止后续超期跟踪。");
    });
  }
  async function submit(action: "start" | "reply" | "close", reason?: string) {
    if (!detail) return false;
    const current = detail;
    let done = false;
    await run(async () => {
      const value = await read(
        typedApi.POST("/api/v1/hazards/{case_id}/actions", {
          headers: { "x-csrf-token": csrf },
          params: { path: { case_id: current.id } },
          body: {
            version: current.version,
            action,
            comment:
              action === "start" ? "企业确认开始整改" : action === "close" ? (reason ?? "") : comment,
            rich_document: action === "reply" ? document : null,
            ...(action === "reply"
              ? {
                  contact: { name, phone },
                  performed_at: performed
                    ? new Date(performed).toISOString()
                    : null,
                }
              : {}),
          },
        }),
      );
      setDetail(value);
      if (action !== "start") {
        clearReply();
        setReplyOpen(false);
      }
      done = true;
      setRevision((r) => r + 1);
      setMessage(
        action === "close"
          ? "跟踪已关闭，停止后续超期跟踪。"
          : action === "reply"
            ? "完成反馈已留存，监管跟踪仍继续。"
            : "已开始整改。",
      );
    });
    return done;
  }
  async function upload(file: File) {
    if (!detail) return;
    const id = detail.id;
    await run(async () => {
      const form = new FormData();
      form.set("file", file);
      await read(
        typedApi.POST("/api/v1/hazards/{case_id}/attachments", {
          params: { path: { case_id: id } },
          headers: { "x-csrf-token": csrf },
          body: { file: file.name },
          bodySerializer: () => form,
        }),
      );
      const value = await read(
        typedApi.GET("/api/v1/hazards/{case_id}", {
          params: { path: { case_id: id } },
          cache: "no-store",
        }),
      );
      setDetail(value);
      setMessage("证明材料已上传，提交反馈后冻结。");
    });
  }
  async function remove(id: number) {
    if (!detail) return;
    const caseId = detail.id;
    await run(async () => {
      await read(
        typedApi.DELETE(
          "/api/v1/hazards/{case_id}/attachments/{attachment_id}",
          {
            params: { path: { case_id: caseId, attachment_id: id } },
            headers: { "x-csrf-token": csrf },
          },
        ),
      );
      setDetail(
        await read(
          typedApi.GET("/api/v1/hazards/{case_id}", {
            params: { path: { case_id: caseId } },
            cache: "no-store",
          }),
        ),
      );
    });
  }
  async function download() {
    if (exportLock.current || busy || loading || listError) return;
    exportLock.current = true;
    setExporting(true);
    setError("");
    const controller = new AbortController();
    exportRequest.current = controller;
    try {
      const value = await read(
        typedApi.GET("/api/v1/hazards/export", {
          params: { query: applied },
          parseAs: "blob",
          signal: controller.signal,
          cache: "no-store",
        }),
      );
      if (controller.signal.aborted) return;
      if (value.type.split(";")[0] !== "text/csv")
        throw new Error("未收到CSV文件，请重试");
      if (downloadUrl.current) URL.revokeObjectURL(downloadUrl.current);
      const url = URL.createObjectURL(value);
      downloadUrl.current = url;
      const anchor = window.document.createElement("a");
      anchor.href = url;
      anchor.download = "ronghub-hazards.csv";
      window.document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => {
        URL.revokeObjectURL(url);
        if (downloadUrl.current === url) downloadUrl.current = null;
      }, 1000);
    } catch (error) {
      if (!controller.signal.aborted)
        setError(error instanceof Error ? error.message : "导出失败");
    } finally {
      exportLock.current = false;
      if (!controller.signal.aborted) setExporting(false);
    }
  }
  const pending =
    detail?.materials.filter((item) => item.action_id === null) ?? [];
  const images = detail
    ? pending
        .filter((item) =>
          ["image/png", "image/jpeg"].includes(item.content_type),
        )
        .map((item) => ({
          id: item.id,
          label: item.filename,
          url: `/api/v1/hazards/${detail.id}/attachments/${item.id}/download`,
        }))
    : [];
  return (
    <section
      className="panel hazard-panel safety-workspace"
      ref={workspaceRef}
      aria-label="隐患督办工作区"
    >
      {canCreate && role === "regulator" && creating && (
        <HazardCreate
          csrf={csrf}
          parentBusy={busy}
          onDirty={setRegistrationDirty}
          onBack={() => {
            if (!canLeave()) return;
            setCreating(false);
            setRegistrationDirty(false);
            setError("");
          }}
          onCreated={(value) => {
            setCreating(false);
            setRegistrationDirty(false);
            setDetail(value);
            clearReply();
            setReplyOpen(false);
            setPage(1);
            setRevision((r) => r + 1);
            setMessage("隐患已登记发布，进入跟踪中。");
          }}
        />
      )}
      <div className="record-pane record-list" hidden={!!detail || creating}>
        <div className="section-heading panel-title">
          <h2>{role === "regulator" ? "隐患督办管理" : "隐患督办"}</h2>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {message && (
          <p className="notice" role="status">
            {message}
          </p>
        )}
        <QueryBar
          label="隐患督办筛选"
          busy={busy || exporting}
          searchLabel="查询督办"
          resetLabel="重置督办筛选"
          moreLabel="更多筛选"
          onSearch={() => {
            setApplied({ ...draft });
            setPage(1);
            setError("");
          }}
          onReset={() => {
            setDraft({ ...emptyQuery });
            setApplied({ ...emptyQuery });
            setPage(1);
            setError("");
          }}
          more={
            <>
              <label>
                跟踪状态
                <select
                  aria-label="督办跟踪状态筛选"
                  value={draft.status ?? ""}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      status:
                        e.target.value === "tracking"
                          ? "tracking"
                          : e.target.value === "closed"
                            ? "closed"
                            : "",
                    })
                  }
                >
                  <option value="">全部</option>
                  <option value="tracking">跟踪中</option>
                  <option value="closed">已关闭</option>
                </select>
              </label>
              <label>
                期限状态
                <select
                  aria-label="督办期限状态筛选"
                  value={draft.overdue === undefined ? "" : String(draft.overdue)}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      overdue: e.target.value === "" ? undefined : e.target.value === "true",
                    })
                  }
                >
                  <option value="">全部</option>
                  <option value="true">已告警（超期未完成）</option>
                  <option value="false">未超期 / 已停止跟踪</option>
                </select>
              </label>
            </>
          }
        >
          <label>
            隐患名称
            <input
              aria-label="督办检索名称"
              placeholder="请输入隐患、场站或运营商"
              value={draft.q ?? ""}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
            />
          </label>
          <div className="query-range">
            <span className="query-range-label">创建时间</span>
            <input
              aria-label="督办创建开始日"
              type="date"
              value={draft.created_from ?? ""}
              onChange={(e) => setDraft({ ...draft, created_from: e.target.value || undefined })}
            />
            <em>至</em>
            <input
              aria-label="督办创建结束日"
              type="date"
              value={draft.created_to ?? ""}
              onChange={(e) => setDraft({ ...draft, created_to: e.target.value || undefined })}
            />
          </div>
          <label>
            整改进度
            <select
              aria-label="督办整改进度筛选"
              value={draft.progress ?? ""}
              onChange={(e) => {
                const progress = e.target.value;
                setDraft({
                  ...draft,
                  progress:
                    progress === "completed" || progress === "in_progress" || progress === "not_started"
                      ? progress
                      : "",
                });
              }}
            >
              <option value="">全部</option>
              <option value="not_started">未开始</option>
              <option value="in_progress">整改中</option>
              <option value="completed">已完成</option>
            </select>
          </label>
        </QueryBar>
        <TableToolbar>
          {canCreate && role === "regulator" && (
            <button
              type="button"
              className="primary"
              aria-label="登记新隐患"
              disabled={busy}
              onClick={() => {
                setError("");
                setCreating(true);
              }}
            >
              新增
            </button>
          )}
          {canExport && (
            <button
              className={canCreate && role === "regulator" ? "primary" : "primary"}
              aria-label="导出督办 CSV"
              disabled={busy || loading || exporting || Boolean(listError)}
              onClick={() => void download()}
              title="导出已查询结果，最多 10,000 条"
            >
              {exporting ? "正在导出…" : "导出"}
            </button>
          )}
        </TableToolbar>
        {listError && (
          <p role="alert" className="error">
            {listError}
          </p>
        )}
        <div
          className="table-wrap"
          role="region"
          aria-label="隐患督办记录"
          aria-busy={loading}
          tabIndex={0}
        >
          <table aria-label="隐患督办列表" className="fit-table">
            <thead>
              <tr>
                {[
                  "隐患名称",
                  ...(role === "regulator" ? ["目标运营商"] : []),
                  "隐患站点",
                  "隐患分级",
                  "整改期限",
                  "整改进度",
                  "创建时间",
                  "隐患状态",
                  ...(role === "regulator" ? ["备注说明"] : []),
                  "操作",
                ].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list?.items.map((item) => {
                const alerted = item.status === "tracking" && item.overdue;
                return (
                  <tr key={item.id}>
                    <td className="mid record-list-key" title={`HAZ-${item.id}`}>
                      {item.title}
                    </td>
                    {role === "regulator" && <td className="mid">{item.operator_name}</td>}
                    <td className="mid">{item.station_name}</td>
                    <td className="nowrap">
                      {item.severity === "major" ? (
                        <em className="red">重大（挂牌督办）</em>
                      ) : (
                        "一般"
                      )}
                    </td>
                    <td className="cell-meta">{clock(item.due_at)}</td>
                    <td className="nowrap">
                      {item.progress === "completed" ? "已完成" : progressName[item.progress]}
                    </td>
                    <td className="cell-meta">{clock(item.created_at)}</td>
                    <td className="nowrap">
                      <em className={alerted ? "red" : item.status === "tracking" ? "amber" : "muted"}>
                        {alerted ? "已告警" : item.status === "tracking" ? "跟踪中" : "已关闭"}
                      </em>
                    </td>
                    {role === "regulator" && (
                      <td className="wide">
                        <span className="cell-clamp" title={item.description}>
                          {item.description || "—"}
                        </span>
                      </td>
                    )}
                    <td className="nowrap">
                      <div className="row-links">
                        <RowLink disabled={busy || loading} onClick={() => void open(item.id)}>
                          详情
                        </RowLink>
                        {role === "regulator" && canClose && (
                          <RowLink
                            danger
                            disabled={busy || loading || item.status !== "tracking"}
                            onClick={() => {
                              setRowClose(item);
                              setRowCloseReason("");
                            }}
                          >
                            关闭
                          </RowLink>
                        )}
                        {role === "operator" && (canReply || canMaterials) && (
                          <RowLink
                            disabled={busy || loading || item.status !== "tracking"}
                            onClick={() => void open(item.id, true)}
                          >
                            整改
                          </RowLink>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!loading && list?.total === 0 && (
            <p className="empty-state">当前查询没有隐患督办记录</p>
          )}
        </div>
        <Pager
          page={page}
          pageSize={list?.page_size ?? 20}
          total={list?.total ?? 0}
          busy={busy || loading}
          onPage={setPage}
          prevLabel="督办上一页"
          nextLabel="督办下一页"
          showTotal={!loading && !listError && list !== null}
        />
        {rowClose && (
          <ConfirmDialog
            busy={busy}
            message="关闭后，不再进行跟踪告警，请确认？"
            onCancel={() => setRowClose(null)}
            onConfirm={() => void closeFromRow()}
          >
            <label className="confirm-field">
              关闭依据
              <textarea
                aria-label="督办关闭依据"
                value={rowCloseReason}
                maxLength={4000}
                placeholder="请填写关闭依据"
                onChange={(e) => setRowCloseReason(e.target.value)}
              />
            </label>
          </ConfirmDialog>
        )}
      </div>
      {error && detail && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {message && detail && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      {detail && (
        <HazardDetailView
          detail={detail}
          role={role}
          busy={busy}
          canReply={canReply}
          canMaterials={canMaterials}
          canClose={canClose}
          replyOpen={replyOpen}
          reply={{ comment, document, name, phone, performed }}
          images={images}
          onReplyChange={(next) => {
            if (next.comment !== undefined) setComment(next.comment);
            if (next.document !== undefined) setDocument(next.document);
            if (next.name !== undefined) setName(next.name);
            if (next.phone !== undefined) setPhone(next.phone);
            if (next.performed !== undefined) setPerformed(next.performed);
          }}
          onBack={closeDetail}
          onOpenReply={() => setReplyOpen(true)}
          onCancelReply={() => {
            if (dirty && !window.confirm("整改反馈尚未保存，确定关闭？")) return;
            clearReply();
            setReplyOpen(false);
          }}
          onStart={() => void submit("start")}
          onSubmitReply={() => void submit("reply")}
          onUpload={(file) => void upload(file)}
          onRemove={(id) => void remove(id)}
          onCloseCase={(reason) => submit("close", reason)}
        />
      )}
    </section>
  );
}
