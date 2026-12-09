"use client";
import { FilePicker } from "./ui/file-picker";
import { useBusinessView, useInboxTarget } from "./business-view-context";
import { useRecordFocus } from "./use-record-focus";
import {
  useWorkspaceLeave,
  type LeaveGuardRegistrar,
} from "./business-workspace";
import { usePageRefresh } from "./page-refresh";
import { Pager, QueryBar, RowLink, TableToolbar } from "./list-kit";
import { NoticeRecords } from "./notice-records";
import { OperatorNotices } from "./operator-notices";
import { NoticeRecipients } from "./notice-recipients";
import { apiFetch } from "../lib/api-fetch";
import { useCapability, useGlobalScope } from "./permissions";
import { useEffect, useRef, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import dynamic from "next/dynamic";
const RichEditor = dynamic(
  () => import("./rich-editor").then((module) => module.RichEditor),
  { ssr: false, loading: () => <p className="muted">正在加载正文编辑器…</p> },
);
import {
  RichContent,
  documentFromEditor,
  editorDocument,
  type RichDocument,
} from "./rich-document";
type ReplyImage = { id: number; file: File; url: string };
function replyImages(
  document: RichDocument | null,
  resolve: (id: number) => number | null,
): RichDocument | null {
  if (!document) return null;
  type Node = RichDocument["content"][number];
  function visit(node: Node): Node | null {
    if (node.type === "privateImage") {
      const id = resolve(Number(node.attrs?.attachment_id));
      return id === null
        ? null
        : { ...node, attrs: { ...node.attrs, attachment_id: id } };
    }
    return {
      ...node,
      ...(node.content
        ? {
            content: node.content
              .map(visit)
              .filter((value): value is Node => value !== null),
          }
        : {}),
    };
  }
  return {
    type: "doc",
    content: document.content
      .map(visit)
      .filter((value): value is Node => value !== null),
  };
}
type Article = ApiSchemas["ContentListItem"];
type Detail = ApiSchemas["ContentDetail"];
const kinds: Record<string, string> = {
  announcement: "公告",
  protocol: "监管协议",
  news: "资讯",
  contact: "联系方式",
  notice: "通知",
};
const statuses: Record<string, string> = {
  draft: "草稿",
  published: "已发布",
  withdrawn: "已撤下",
  deleted: "已删除（保留历史）",
};
const empty = {
  portal_public: false,
  requires_reply: false,
  kind: "announcement",
  title: "",
  body: "",
  rich_document: null as RichDocument | null,
  audience: "all",
  operator_id: "",
  recipient_ids: [] as number[],
};
type PublicationFilters = {
  publish_state: "" | "pending" | "published" | "withdrawn";
  published_from: string;
  published_to: string;
  replied: string;
};
const noPublicationFilters: PublicationFilters = {
  publish_state: "",
  published_from: "",
  published_to: "",
  replied: "",
};
export function ContentPanel({
  role,
  csrf,
  registerLeaveGuard,
}: {
  role: string;
  csrf: string;
  registerLeaveGuard?: LeaveGuardRegistrar;
}) {
  const globalScope = useGlobalScope();
  const canCreate = useCapability("content.create");
  const canEdit = useCapability("content.edit");
  const canPublish = useCapability("content.publish");
  const canPublic = useCapability("content.public");
  const canWithdraw = useCapability("content.withdraw");
  const canDelete = useCapability("content.delete");
  const canExport = useCapability("content.export");
  const canManage = useCapability("content.manage") && globalScope,
    canReply = useCapability("content.reply");
  const draftBaseline = useRef(JSON.stringify(empty));
  const [items, setItems] = useState<Article[]>([]),
    [operators, setOperators] = useState<{ id: number; name: string }[]>([]),
    [draft, setDraft] = useState(empty),
    [editing, setEditing] = useState<Article | null>(null),
    [showForm, setShowForm] = useState(false),
    // Prototype XewPRz7gF / 3FviN7-2D: files chosen before the first save and the
    // publish time go out with 提交 / 推送.
    [stagedFiles, setStagedFiles] = useState<File[]>([]),
    [draftPublishAt, setDraftPublishAt] = useState(""),
    [manage, setManage] = useState(canManage && role === "regulator"),
    [page, setPage] = useState(1),
    [pageSize, setPageSize] = useState(role === "regulator" ? 10 : 20),
    [total, setTotal] = useState(0),
    [q, setQ] = useState(""),
    [appliedQ, setAppliedQ] = useState(""),
    [includeDeleted, setIncludeDeleted] = useState(false),
    [selection, setSelection] = useState<Record<number, number>>({}),
    [batchPending, setBatchPending] = useState<{
      action: "publish" | "delete";
      items: { id: number; version: number }[];
    } | null>(null),
    [batchAt, setBatchAt] = useState(""),
    [recordsVersion, setRecordsVersion] = useState(0),
    [showRecipientRecords, setShowRecipientRecords] = useState(false),
    [listLoading, setListLoading] = useState(false),
    [detail, setDetail] = useState<Detail | null>(null),
    [draftAssets, setDraftAssets] = useState<ApiSchemas["ContentAttachment"][]>(
      [],
    ),
    [reply, setReply] = useState(""),
    // Prototype bT8j_6ApW: the operator reply form opens from 回复, not with the detail.
    [replyOpen, setReplyOpen] = useState(false),
    [replyDocument, setReplyDocument] = useState<RichDocument | null>(null),
    [replyContact, setReplyContact] = useState(""),
    [replyPhone, setReplyPhone] = useState(""),
    [replyFiles, setReplyFiles] = useState<ReplyImage[]>([]),
    [publishAt, setPublishAt] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [contentView] = useBusinessView(
    role === "regulator" ? "information" : "all",
  );
  const operatorNotice = role === "operator" && contentView === "notice";
  const noticeManagement =
    role === "regulator" && canManage && manage && contentView === "notice";
  const operatorReading = role === "operator" && !manage;
  const publicationManagement = manage && contentView === "information";
  const protocolManagement = manage && contentView === "protocol";
  const publishingList = publicationManagement || noticeManagement;
  const showDraftSelection =
    manage && (canPublish || canDelete) &&
    (!publishingList || items.some((item) => item.status === "draft"));
  const [publicationDraft, setPublicationDraft] =
    useState(noPublicationFilters);
  const [publicationFilters, setPublicationFilters] =
    useState(noPublicationFilters);
  const publicationQuery = {
    publish_state: publicationFilters.publish_state || undefined,
    published_from: publicationFilters.published_from || undefined,
    published_to: publicationFilters.published_to || undefined,
    replied: publicationFilters.replied
      ? publicationFilters.replied === "true"
      : undefined,
  };
  const [kindFilter, setKindFilter] = useState<
    | ""
    | "announcement"
    | "news"
    | "notice"
    | "protocol"
    | "contact"
    | "information"
  >(
    contentView === "notice"
      ? "notice"
      : contentView === "protocol"
        ? "protocol"
        : contentView === "information"
          ? "information"
          : "",
  );
  const newDraft = {
    ...empty,
    kind:
      contentView === "notice"
        ? "notice"
        : contentView === "protocol"
          ? "protocol"
          : "announcement",
    audience: contentView === "notice" ? "operator" : "all",
  };
  const availableKinds = Object.entries(kinds).filter(([key]) =>
    contentView === "notice"
      ? key === "notice"
      : contentView === "protocol"
        ? key === "protocol"
        : contentView === "information"
          ? !["notice", "protocol"].includes(key)
          : true,
  );
  const replyImageSequence = useRef(1);
  const replyObjectUrls = useRef(new Set<string>());
  useEffect(() => {
    const active = new Set(replyFiles.map((image) => image.url));
    for (const url of replyObjectUrls.current)
      if (!active.has(url)) {
        URL.revokeObjectURL(url);
        replyObjectUrls.current.delete(url);
      }
  }, [replyFiles]);
  useEffect(
    () => () => {
      for (const url of replyObjectUrls.current) URL.revokeObjectURL(url);
    },
    [],
  );
  const listSequence = useRef(0),
    listController = useRef<AbortController | null>(null);
  const preservedPage = useRef<{
    page: number;
    q: string;
    includeDeleted: boolean;
    manage: boolean;
  } | null>(null);
  async function load() {
    const sequence = ++listSequence.current;
    listController.current?.abort();
    const controller = new AbortController();
    listController.current = controller;
    setListLoading(true);
    try {
      const { data, error } = await typedApi.GET("/api/v1/content", {
        params: {
          query: {
            manage,
            page,
            page_size: pageSize,
            q: appliedQ,
            include_deleted: includeDeleted,
            kind: kindFilter,
            ...publicationQuery,
          },
        },
        signal: controller.signal,
        cache: "no-store",
      });
      if (sequence !== listSequence.current || controller.signal.aborted)
        return;
      if (!data) throw new Error(apiError(error, "内容列表读取失败"));
      const last = Math.max(1, Math.ceil(data.total / data.page_size));
      if (page > last) {
        preservedPage.current = {
          page: last,
          q: appliedQ,
          includeDeleted,
          manage,
        };
        setPage(last);
        return;
      }
      setItems(data.items);
      setTotal(data.total);
    } catch (error) {
      if (controller.signal.aborted || sequence !== listSequence.current)
        return;
      throw error;
    } finally {
      if (sequence === listSequence.current) setListLoading(false);
    }
  }
  async function applyBatch() {
    if (!batchPending) return;
    await run(async () => {
      const { data, error } = await typedApi.POST(
        "/api/v1/content/batch-actions",
        {
          body: {
            ...batchPending,
            published_at:
              batchPending.action === "publish" && batchAt
                ? new Date(batchAt + "+08:00").toISOString()
                : null,
          },
          headers: { "x-csrf-token": csrf },
        },
      );
      if (!data) throw new Error(apiError(error, "批量操作失败，整批未提交"));
      setBatchPending(null);
      setSelection({});
      setDetail(null);
      setBatchAt("");
      setRecordsVersion((v) => v + 1);
      await load();
    });
  }
  async function getDetail(id: number) {
    const { data, error } = await typedApi.GET("/api/v1/content/{article_id}", {
      params: { path: { article_id: id }, query: { manage } },
      cache: "no-store",
    });
    if (!data) throw new Error(apiError(error, "内容详情读取失败"));
    return data;
  }
  async function open(id: number, withReply = false) {
    setDetail(await getDetail(id));
    setReplyOpen(withReply);
    setReply("");
    setReplyDocument(null);
    setReplyContact("");
    setReplyPhone("");
    setReplyFiles([]);
    setPublishAt("");
  }
  useInboxTarget("notice", (id, task) => {
    void run(() => open(id, task && canReply));
  });
  function editDraft(article: Detail) {
    if (article.status !== "draft") throw Error("内容状态已变化，请刷新列表");
    const value = {
      kind: article.kind,
      requires_reply: article.requires_reply ?? false,
      portal_public: article.portal_public,
      title: article.title,
      body: article.body,
      rich_document: article.rich_document ?? null,
      audience: article.kind === "notice" ? "operator" : article.audience,
      recipient_ids:
        article.recipient_ids ??
        (article.operator_id ? [article.operator_id] : []),
      operator_id: article.operator_id ? String(article.operator_id) : "",
    };
    draftBaseline.current = JSON.stringify(value);
    setEditing(article);
    setDraft(value);
    setDraftAssets(article.attachments);
    setShowForm(true);
    setStagedFiles([]);
    setDraftPublishAt("");
  }
  async function assetChanged() {
    if (!editing) return;
    const data = await getDetail(editing.id);
    setEditing(data);
    setDetail(data);
    setDraftAssets(data.attachments);
  }
  async function uploadAsset(file: File) {
    if (!editing) return;
    await run(async () => {
      const body = new FormData();
      body.set("file", file);
      body.set("version", String(editing.version));
      const response = await apiFetch(
        `/api/v1/content/${editing.id}/attachments`,
        { method: "POST", headers: { "x-csrf-token": csrf }, body },
      );
      if (!response.ok)
        throw new Error(apiError(await response.json(), "附件上传失败"));
      await assetChanged();
    });
  }
  async function deleteAsset(id: number) {
    if (!editing) return;
    await run(async () => {
      const { data, error } = await typedApi.DELETE(
        "/api/v1/content/{article_id}/attachments/{attachment_id}",
        {
          params: {
            path: { article_id: editing.id, attachment_id: id },
            query: { version: editing.version },
          },
          headers: { "x-csrf-token": csrf },
        },
      );
      if (!data) throw new Error(apiError(error, "附件删除失败"));
      await assetChanged();
    });
  }
  function closeForm() {
    setShowForm(false);
    setEditing(null);
    setDraft(empty);
    setDraftAssets([]);
    setStagedFiles([]);
    setDraftPublishAt("");
  }
  // Saves the draft and uploads any files picked before the first save.
  async function saveDraft() {
    if (draft.kind === "notice" && !draft.recipient_ids.length)
      throw new Error("请至少选择一家推送运营商");
    const body = {
      ...draft,
      requires_reply: draft.kind === "notice" && draft.requires_reply,
      recipient_ids: draft.kind === "notice" ? draft.recipient_ids : null,
      operator_id:
        draft.kind !== "notice" && draft.audience === "operator" && draft.operator_id
          ? Number(draft.operator_id)
          : null,
    };
    const result = editing
      ? await typedApi.PATCH("/api/v1/content/{article_id}", {
          params: { path: { article_id: editing.id } },
          body: { ...body, version: editing.version },
          headers: { "x-csrf-token": csrf },
        })
      : await typedApi.POST("/api/v1/content", { body, headers: { "x-csrf-token": csrf } });
    if (!result.data) throw new Error(apiError(result.error, "草稿保存失败"));
    let current: { id: number; version: number } = result.data;
    for (const file of stagedFiles) {
      const form = new FormData();
      form.set("file", file);
      form.set("version", String(current.version));
      const response = await apiFetch(`/api/v1/content/${current.id}/attachments`, {
        method: "POST",
        headers: { "x-csrf-token": csrf },
        body: form,
      });
      if (!response.ok)
        throw new Error(apiError(await response.json(), `附件 ${file.name} 上传失败，草稿已保存`));
      current = await getDetail(current.id);
    }
    setStagedFiles([]);
    return current;
  }
  // 提交 / 推送: save, then publish at the chosen time (or now).
  async function submitAndPublish() {
    if (!draft.title.trim() || !draft.body.trim()) {
      setError(`请填写${draft.kind === "notice" ? "通知" : "公告"}名称和内容`);
      return;
    }
    await run(async () => {
      const saved = await saveDraft();
      const latest = await getDetail(saved.id);
      const { data, error } = await typedApi.POST("/api/v1/content/{article_id}/actions", {
        params: { path: { article_id: saved.id } },
        headers: { "x-csrf-token": csrf },
        body: {
          action: "publish",
          version: latest.version,
          published_at: draftPublishAt ? new Date(draftPublishAt + "+08:00").toISOString() : null,
        },
      });
      if (!data) throw new Error(apiError(error, "草稿已保存，发布失败"));
      closeForm();
      await load();
      await open(saved.id);
    });
  }
  async function run(fn: () => Promise<void>) {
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
  const pageRefreshRevision = usePageRefresh();
  useEffect(() => {
    const kept = preservedPage.current;
    preservedPage.current = null;
    if (
      kept &&
      kept.page === page &&
      kept.q === appliedQ &&
      kept.includeDeleted === includeDeleted &&
      kept.manage === manage
    )
      return;
    setDetail(null);
  }, [
    manage,
    page,
    appliedQ,
    includeDeleted,
    kindFilter,
    publicationFilters,
    pageSize,
  ]);
  useEffect(() => {
    if (operatorNotice) return;
    load().catch((e) => setError(e.message));
    return () => {
      ++listSequence.current;
      listController.current?.abort();
    };
  }, [
    operatorNotice,
    manage,
    page,
    pageSize,
    appliedQ,
    publicationFilters,
    includeDeleted,
    kindFilter,
    pageRefreshRevision,
  ]);
  useEffect(() => {
    if (canManage && role === "regulator")
      typedApi
        .GET("/api/v1/operators")
        .then(({ data, error }) => {
          if (!data) throw new Error(apiError(error, "企业选项读取失败"));
          setOperators(data.items);
        })
        .catch((e) => setError(e.message));
  }, [role, pageRefreshRevision]);
  async function sendReply() {
    if (!detail) return;
    const document = replyImages(replyDocument, (id) => {
      const index = replyFiles.findIndex((image) => image.id === id);
      if (index < 0) throw new Error("回复引用的图片已移除，请检查正文");
      return index + 1;
    });
    if (replyFiles.length) {
      const body = new FormData();
      body.set("body", reply);
      if (document) body.set("rich_document", JSON.stringify(document));
      body.set("contact_name", replyContact);
      body.set("contact_phone", replyPhone);
      replyFiles.forEach((image) => body.append("files", image.file));
      const result = await typedApi.POST(
        "/api/v1/content/{article_id}/replies/with-images",
        {
          params: { path: { article_id: detail.id } },
          headers: { "x-csrf-token": csrf },
          body: {
            body: reply,
            contact_name: replyContact || null,
            contact_phone: replyPhone || null,
            files: replyFiles.map((image) => image.file.name),
            rich_document: document ? JSON.stringify(document) : null,
          },
          bodySerializer: () => body,
        },
      );
      if (!result.data)
        throw new Error(apiError(result.error, "图文回复提交失败"));
    } else {
      const { data, error } = await typedApi.POST(
        "/api/v1/content/{article_id}/replies",
        {
          params: { path: { article_id: detail.id } },
          body: {
            body: reply,
            rich_document: document,
            contact_name: replyContact || null,
            contact_phone: replyPhone || null,
          },
          headers: { "x-csrf-token": csrf },
        },
      );
      if (!data) throw new Error(apiError(error, "通知回复失败"));
    }
    await open(detail.id);
    setRecordsVersion((v) => v + 1);
  }
  async function act(action: string) {
    if (!detail) return;
    await run(async () => {
      const { data, error } = await typedApi.POST(
        "/api/v1/content/{article_id}/actions",
        {
          params: { path: { article_id: detail.id } },
          headers: { "x-csrf-token": csrf },
          body: {
            action,
            version: detail.version,
            published_at:
              action === "publish" && publishAt
                ? new Date(publishAt + "+08:00").toISOString()
                : null,
          },
        },
      );
      if (!data) throw new Error(apiError(error, "内容处理失败"));
      await load();
      setRecordsVersion((v) => v + 1);
      await open(detail.id);
    });
  }
  const workspaceRef = useRecordFocus(
    showForm ? -1 : detail?.id,
    showRecipientRecords ? "notice-replies" : undefined,
  );
  const canLeave = useWorkspaceLeave(
    (showForm &&
      (JSON.stringify(draft) !== draftBaseline.current ||
        stagedFiles.length > 0 ||
        !!draftPublishAt)) ||
      !!reply.trim() ||
      !!replyContact ||
      !!replyPhone ||
      replyFiles.length > 0 ||
      !!publishAt,
    busy,
    registerLeaveGuard,
  );
  return (
    <section className="business-stack content-workspace" ref={workspaceRef}>
      {(detail || showForm) && error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {canManage && role === "regulator" && showForm && (
        <section className="panel record-detail content-editor-panel">
          <div className="panel-title">
            <h2>
              {editing
                ? draft.kind === "notice"
                  ? "修改通知"
                  : "修改资讯"
                : draft.kind === "notice"
                  ? "新增通知"
                  : "新增资讯"}
            </h2>
            <div className="action-row view-heading-actions">
              <button
                type="button"
                className="outline"
                aria-label="取消正文编辑"
                disabled={busy}
                onClick={() => {
                  if (canLeave()) closeForm();
                }}
              >
                返回
              </button>
              <button
                type="submit"
                form="content-form"
                className="outline"
                aria-label="保存内容草稿"
                disabled={busy}
              >
                暂存草稿
              </button>
              {canPublish && (
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void submitAndPublish()}
                >
                  {draft.kind === "notice" ? "推送" : "提交"}
                </button>
              )}
            </div>
          </div>
          {showForm && (editing ? canEdit : canCreate) && (
            <form
              id="content-form"
              className="content-editor"
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  const a = await saveDraft();
                  closeForm();
                  await load();
                  await open(a.id);
                });
              }}
            >
              <section className="content-editor-block">
                <h3>{draft.kind === "notice" ? "通知信息" : "公告信息"}</h3>
                <div className="task-form-grid">
                  <label className="task-form-field">
                    <span className="required">{draft.kind === "notice" ? "通知名称" : "公告名称"}</span>
                    <input
                      aria-label="内容标题"
                      placeholder={draft.kind === "notice" ? "请输入通知名称" : "请输入公告名称"}
                      value={draft.title}
                      onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                      required
                      maxLength={150}
                    />
                  </label>
                  {canPublish && (
                    <label className="task-form-field">
                      <span>{draft.kind === "notice" ? "推送时间" : "发布时间"}</span>
                      <span className="task-form-inline">
                        <input
                          type="datetime-local"
                          aria-label="内容定时发布时间"
                          value={draftPublishAt}
                          onChange={(e) => setDraftPublishAt(e.target.value)}
                        />
                        <small className="muted">北京时间；留空则提交后立即{draft.kind === "notice" ? "推送" : "发布"}</small>
                      </span>
                    </label>
                  )}
                  {draft.kind === "notice" && (
                    <div className="task-form-field">
                      <span className="required">推送运营商</span>
                      <div>
                        <NoticeRecipients
                          value={draft.recipient_ids}
                          onChange={(recipient_ids) => setDraft({ ...draft, recipient_ids })}
                          disabled={busy}
                        />
                        <label className="notice-reply-option">
                          <input
                            type="checkbox"
                            checked={draft.requires_reply}
                            onChange={(event) => setDraft({ ...draft, requires_reply: event.target.checked })}
                          />
                          要求运营商回复
                        </label>
                        <p className="field-hint">多选会批量生成多条推送记录。</p>
                      </div>
                    </div>
                  )}
                </div>
              </section>
              <section className="content-editor-block">
                <h3>{draft.kind === "notice" ? "通知内容" : "公告内容"}</h3>
                <div className="task-form-grid">
                  <div className="task-form-field">
                    <span className="required">{draft.kind === "notice" ? "通知内容" : "公告内容"}</span>
                    <RichEditor
                      key={editing?.id ?? "new"}
                      document={draft.rich_document}
                      body={draft.body}
                      articleId={editing?.id ?? null}
                      disabled={busy}
                      onChange={(rich_document, body) =>
                        setDraft((current) => ({ ...current, rich_document, body }))
                      }
                    />
                  </div>
                  <div className="task-form-field">
                    <span>附件上传</span>
                    <div className="article-assets">
                      <FilePicker
                        type="file"
                        aria-label="上传内容附件"
                        disabled={busy}
                        accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (!file) return;
                          if (editing) uploadAsset(file);
                          else setStagedFiles((files) => [...files, file]);
                        }}
                      />
                      <small className="muted">
                        支持 pdf、png、jpg、docx、xlsx 格式文件上传，单个文件不超过 10M，每篇最多 10 份。
                      </small>
                      {stagedFiles.map((file, index) => (
                        <div className="material-row" key={`${file.name}-${index}`}>
                          <span>
                            {file.name} · {Math.ceil(file.size / 1024)}KB · 待上传
                          </span>
                          <button
                            type="button"
                            className="outline"
                            disabled={busy}
                            aria-label={`移除待上传附件 ${file.name}`}
                            onClick={() => setStagedFiles((files) => files.filter((_, i) => i !== index))}
                          >
                            移除
                          </button>
                        </div>
                      ))}
                      {draftAssets.map((asset) => (
                        <div className="material-row" key={asset.id}>
                          <span>
                            {asset.filename} · {Math.ceil(asset.size / 1024)}KB
                          </span>
                          {["image/png", "image/jpeg"].includes(asset.content_type) && (
                            <button
                              type="button"
                              className="outline"
                              disabled={busy}
                              aria-label={`插入正文图片 ${asset.filename}`}
                              onClick={() =>
                                setDraft((current) => {
                                  const doc =
                                    current.rich_document ??
                                    documentFromEditor(editorDocument(null, current.body));
                                  return {
                                    ...current,
                                    rich_document: {
                                      ...doc,
                                      content: [
                                        ...doc.content,
                                        {
                                          type: "privateImage",
                                          attrs: { attachment_id: asset.id, alt: asset.filename },
                                        },
                                      ],
                                    },
                                  };
                                })
                              }
                            >
                              插入正文图片
                            </button>
                          )}
                          <button
                            type="button"
                            className="outline"
                            disabled={busy}
                            onClick={() => deleteAsset(asset.id)}
                            aria-label={`删除内容附件 ${asset.filename}`}
                          >
                            删除附件
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </section>
              <section className="content-editor-block content-editor-scope">
                <h3>发布范围</h3>
                <div className="content-scope-row">
                  <label>
                    内容类型
                    <select
                      aria-label="内容类型"
                      value={draft.kind}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          kind: e.target.value,
                          portal_public: ["announcement", "news", "contact"].includes(e.target.value)
                            ? draft.portal_public
                            : false,
                          audience: e.target.value === "notice" ? "operator" : draft.audience,
                          recipient_ids: [],
                          operator_id: "",
                        })
                      }
                    >
                      {availableKinds.map(([v, n]) => (
                        <option key={v} value={v}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    可见受众
                    <select
                      aria-label="内容受众"
                      disabled={draft.kind === "notice"}
                      value={draft.audience}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          audience: e.target.value,
                          portal_public: e.target.value === "all" ? draft.portal_public : false,
                          operator_id: "",
                        })
                      }
                    >
                      <option value="all">三端共享</option>
                      <option value="regulator">监管人员</option>
                      <option value="association">协会人员</option>
                      <option value="operator">运营商</option>
                    </select>
                  </label>
                  {draft.kind !== "notice" && draft.audience === "operator" && (
                    <label>
                      定向企业
                      <select
                        aria-label="通知定向企业"
                        value={draft.operator_id}
                        onChange={(e) => setDraft({ ...draft, operator_id: e.target.value })}
                      >
                        <option value="">全部运营商</option>
                        {operators.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                {canPublic &&
                  ["announcement", "news", "contact"].includes(draft.kind) &&
                  draft.audience === "all" && (
                    <label className="portal-consent">
                      <span>
                        <input
                          type="checkbox"
                          aria-label="向匿名门户公开"
                          checked={draft.portal_public}
                          onChange={(event) => setDraft({ ...draft, portal_public: event.target.checked })}
                        />
                        向匿名门户公开
                      </span>
                      <small>
                        发布后，互联网上任何人均可阅读正文及全部附件。请核对内容与个人信息；不勾选则仅按登录受众可见。
                      </small>
                    </label>
                  )}
              </section>
            </form>
          )}
        </section>
      )}
      {batchPending && (
        <section className="content-batch-confirm" aria-label="批量操作确认">
          <h3>
            {batchPending.action === "publish"
              ? noticeManagement
                ? "确认推送通知"
                : "确认批量发布"
              : "确认删除草稿"}
          </h3>
          <p>
            共{batchPending.items.length}份：
            {batchPending.items
              .map((row) => `#${row.id} V${row.version}`)
              .join("、")}
            。任一版本或状态变化，整批不提交。删除保留正文、附件和历史；发布后正文不可修改。
          </p>
          {batchPending.action === "publish" && (
            <label>
              批量生效时间（北京时间，可选）
              <input
                type="datetime-local"
                aria-label="批量生效时间"
                value={batchAt}
                onChange={(e) => setBatchAt(e.target.value)}
                disabled={busy}
              />
            </label>
          )}
          <button className="primary" disabled={busy} onClick={applyBatch}>
            {batchPending.action === "publish"
              ? "确认发布所选草稿"
              : "确认删除所选草稿"}
          </button>
          <button
            className="outline"
            disabled={busy}
            onClick={() => {
              setBatchPending(null);
              setBatchAt("");
            }}
          >
            取消批量操作
          </button>
        </section>
      )}
      {operatorNotice && (
        <div className="record-pane" hidden={!!detail || showForm}>
          {error && !detail && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <OperatorNotices
            busy={busy}
            refreshKey={recordsVersion}
            onOpen={(id, withReply) => run(() => open(id, withReply))}
          />
        </div>
      )}
      <section
        className="panel record-pane"
        hidden={
          operatorNotice ||
          (noticeManagement && showRecipientRecords) ||
          !!detail ||
          showForm
        }
      >
        <div className="panel-title">
          <h2>
            {noticeManagement
              ? "自定义通知发布"
              : publicationManagement
                ? "新增发布资讯"
                : protocolManagement
                  ? "监管协议维护"
                  : manage
                    ? "发布内容台账"
                    : "公告资讯与通知"}
          </h2>
          {canManage && role === "regulator" && !publicationManagement && !noticeManagement && !protocolManagement && (
            <button
              className="outline"
              onClick={() => {
                if (!canLeave()) return;
                setManage(!manage);
                setPublicationDraft(noPublicationFilters);
                setPublicationFilters(noPublicationFilters);
                setPage(1);
              }}
            >
              切换到{manage ? "阅读" : "管理"}视图
            </button>
          )}
        </div>
        <QueryBar
          busy={busy || listLoading}
          searchLabel="查询内容"
          resetLabel="重置筛选"
          onSearch={() => {
            setAppliedQ(q);
            setPublicationFilters({ ...publicationDraft });
            setPage(1);
          }}
          onReset={() => {
            setQ("");
            setAppliedQ("");
            setKindFilter(
              noticeManagement ? "notice" : publicationManagement ? "information" : kindFilter,
            );
            setIncludeDeleted(false);
            setPublicationDraft(noPublicationFilters);
            setPublicationFilters({ ...noPublicationFilters });
            setPage(1);
          }}
          more={
            publicationManagement || (manage && !noticeManagement) ? (
              <>
                <label>
                  内容分类
                  <select
                    aria-label="内容分类"
                    value={kindFilter}
                    disabled={busy || listLoading}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (
                        value === "information" ||
                        value === "" ||
                        value === "announcement" ||
                        value === "news" ||
                        value === "notice" ||
                        value === "protocol" ||
                        value === "contact"
                      ) {
                        setKindFilter(value);
                        setPage(1);
                      }
                    }}
                  >
                    {contentView === "all" && <option value="">全部分类</option>}
                    {contentView === "information" && (
                      <option value="information">资讯与公告</option>
                    )}
                    {availableKinds.map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="inline-check">
                  <input
                    type="checkbox"
                    aria-label="显示已删除内容"
                    checked={includeDeleted}
                    onChange={(e) => {
                      setIncludeDeleted(e.target.checked);
                      setPage(1);
                    }}
                  />
                  显示已删除内容
                </label>
              </>
            ) : noticeManagement ? (
              <label className="inline-check">
                <input
                  type="checkbox"
                  aria-label="显示已删除内容"
                  checked={includeDeleted}
                  onChange={(e) => {
                    setIncludeDeleted(e.target.checked);
                    setPage(1);
                  }}
                />
                显示已删除内容
              </label>
            ) : undefined
          }
        >
          {!publicationManagement && !noticeManagement && !manage && (
            <label>
              内容分类
              <select
                aria-label="内容分类"
                value={kindFilter}
                disabled={busy || listLoading}
                onChange={(event) => {
                  const value = event.target.value;
                  if (
                    value === "information" ||
                    value === "" ||
                    value === "announcement" ||
                    value === "news" ||
                    value === "notice" ||
                    value === "protocol" ||
                    value === "contact"
                  ) {
                    setKindFilter(value);
                    setPage(1);
                  }
                }}
              >
                {contentView === "all" && <option value="">全部分类</option>}
                {contentView === "information" && <option value="information">资讯与公告</option>}
                {availableKinds.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            标题
            <input
              aria-label="搜索内容标题"
              placeholder="请输入标题"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          {(publicationManagement || noticeManagement) && (
            <>
              <div className="query-range">
                <span className="query-range-label">
                  {noticeManagement ? "推送时间" : "发布时间"}
                </span>
                <input
                  type="date"
                  aria-label={noticeManagement ? "推送开始日期" : "发布开始日期"}
                  value={publicationDraft.published_from}
                  onChange={(event) =>
                    setPublicationDraft({ ...publicationDraft, published_from: event.target.value })
                  }
                />
                <em>至</em>
                <input
                  type="date"
                  aria-label={noticeManagement ? "推送结束日期" : "发布结束日期"}
                  value={publicationDraft.published_to}
                  onChange={(event) =>
                    setPublicationDraft({ ...publicationDraft, published_to: event.target.value })
                  }
                />
              </div>
              <label>
                {noticeManagement ? "推送状态" : "发布状态"}
                <select
                  aria-label={noticeManagement ? "推送状态" : "发布状态"}
                  value={publicationDraft.publish_state}
                  onChange={(event) =>
                    setPublicationDraft({
                      ...publicationDraft,
                      publish_state: event.target.value as PublicationFilters["publish_state"],
                    })
                  }
                >
                  <option value="">全部</option>
                  <option value="pending">{noticeManagement ? "待推送" : "待发布"}</option>
                  <option value="published">{noticeManagement ? "已推送" : "已发布"}</option>
                  <option value="withdrawn">已撤下</option>
                </select>
              </label>
              {noticeManagement && (
                <label>
                  运营商回复状态
                  <select
                    aria-label="运营商回复状态"
                    value={publicationDraft.replied}
                    onChange={(event) =>
                      setPublicationDraft({ ...publicationDraft, replied: event.target.value })
                    }
                  >
                    <option value="">全部</option>
                    <option value="false">未回复</option>
                    <option value="true">已回复</option>
                  </select>
                </label>
              )}
            </>
          )}
        </QueryBar>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {manage && (
          <TableToolbar>
            {canCreate && (
              <button
                className="primary"
                aria-label="新建内容草稿"
                onClick={() => {
                  if (!canLeave()) return;
                  setManage(true);
                  draftBaseline.current = JSON.stringify(newDraft);
                  setDraft(newDraft);
                  setEditing(null);
                  setShowForm(true);
                  setStagedFiles([]);
                  setDraftPublishAt("");
                }}
              >
                新增
              </button>
            )}
            {canExport && !listLoading && (
              <a
                className="outline export-link"
                aria-label="导出当前查询内容元数据"
                href={`/api/v1/content/export?${new URLSearchParams({
                  q: appliedQ,
                  include_deleted: String(includeDeleted),
                  kind: kindFilter,
                  ...Object.fromEntries(
                    Object.entries(publicationFilters).filter(([, value]) => value),
                  ),
                })}`}
              >
                导出
              </a>
            )}
            {canPublish && (
              <button
                className="outline"
                aria-label={noticeManagement ? "批量推送" : "批量发布草稿"}
                title="勾选草稿后批量办理"
                disabled={busy || showForm || !Object.keys(selection).length}
                onClick={() =>
                  setBatchPending({
                    action: "publish",
                    items: Object.entries(selection).map(([id, version]) => ({
                      id: Number(id),
                      version,
                    })),
                  })
                }
              >
                {noticeManagement ? "批量推送" : "批量发布"}
              </button>
            )}
            {canDelete && !!Object.keys(selection).length && (
              <button
                className="outline"
                disabled={busy || showForm}
                onClick={() =>
                  setBatchPending({
                    action: "delete",
                    items: Object.entries(selection).map(([id, version]) => ({
                      id: Number(id),
                      version,
                    })),
                  })
                }
              >
                批量删除草稿
              </button>
            )}
            {!!Object.keys(selection).length && (
              <button className="outline" disabled={busy} onClick={() => setSelection({})}>
                清空草稿选择
              </button>
            )}
            {noticeManagement && (
              <button
                type="button"
                className="outline"
                onClick={() => {
                  setError("");
                  setShowRecipientRecords(true);
                }}
              >
                查看企业回复记录
              </button>
            )}
            {!!Object.keys(selection).length && (
              <span className="table-toolbar-note">
                已选{Object.keys(selection).length}/100份草稿
              </span>
            )}
          </TableToolbar>
        )}

        {listLoading && <p role="status">正在读取内容…</p>}
        <div className="table-wrap">
          <table
            className={publishingList ? "fit-table content-publishing-table" : "fit-table"}
            aria-label={noticeManagement ? "通知发布列表" : publicationManagement ? "资讯发布列表" : undefined}
          >
            {publishingList && (
              <colgroup>
                {showDraftSelection && <col className="content-selection-column" />}
                <col />
                <col className="content-time-column" />
                <col className="content-state-column" />
                {noticeManagement && (
                  <>
                    <col className="content-reply-column" />
                    <col className="content-time-column" />
                  </>
                )}
                <col className="content-action-column" />
              </colgroup>
            )}
            <thead>
              <tr>
                {showDraftSelection && (
                  <th scope="col" className="nowrap content-selection-cell" aria-label="选择草稿">
                    {publishingList ? "选择" : null}
                  </th>
                )}
                {(noticeManagement
                  ? ["标题", "推送时间", "推送状态", "运营商回复状态", "回复时间", "操作"]
                  : publicationManagement
                    ? ["标题", "发布时间", "发布状态", "操作"]
                    : ["标题", "类型", "发布状态", "发布时间", "操作"]
                ).map((title) => (
                  <th key={title} scope="col">{title}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((a) => {
                const sent =
                  a.status === "published" &&
                  a.published_at &&
                  new Date(a.published_at).getTime() <= Date.now();
                const stateLabel = noticeManagement
                  ? sent
                    ? "已推送"
                    : ["draft", "published"].includes(a.status)
                      ? "待推送"
                      : statuses[a.status]
                  : publicationManagement &&
                      (a.status === "draft" || (a.status === "published" && !sent))
                    ? "待发布"
                    : statuses[a.status];
                const when =
                  a.published_at && (!noticeManagement || sent || a.status === "withdrawn")
                    ? new Date(a.published_at).toLocaleString("zh-CN", {
                        timeZone: "Asia/Shanghai",
                        hour12: false,
                      })
                    : "—";
                const state = (
                  <em className={sent || a.status === "published" ? "green" : "amber"}>
                    {stateLabel}
                  </em>
                );
                return (
                  <tr key={a.id}>
                    {showDraftSelection && (
                      <td className="nowrap content-selection-cell">
                      {a.status === "draft" && (
                        <input
                          type="checkbox"
                          className="row-check"
                          aria-label={`选择草稿 ${a.id}`}
                          checked={selection[a.id] !== undefined}
                          disabled={
                            busy ||
                            showForm ||
                            (selection[a.id] === undefined && Object.keys(selection).length >= 100)
                          }
                          onChange={(e) =>
                            setSelection((current) => {
                              const next = { ...current };
                              if (e.target.checked) next[a.id] = a.version;
                              else delete next[a.id];
                              return next;
                            })
                          }
                        />
                      )}
                      </td>
                    )}
                    <td className={publishingList ? "wide record-list-key" : "wide"} title={`POST-${a.id}`}>
                      {a.title}
                    </td>
                    {noticeManagement ? (
                      <>
                        <td>{when}</td>
                        <td className="nowrap">{state}</td>
                        <td className="nowrap">
                          {a.notice_replies?.operator_count
                            ? `${a.notice_replies.operator_count} 家已回复`
                            : sent
                              ? "未回复"
                              : "—"}
                        </td>
                        <td>
                          {a.notice_replies?.latest_reply_at
                            ? new Date(a.notice_replies.latest_reply_at).toLocaleString("zh-CN", {
                                timeZone: "Asia/Shanghai",
                                hour12: false,
                              })
                            : "—"}
                        </td>
                      </>
                    ) : publicationManagement ? (
                      <>
                        <td>{when}</td>
                        <td className="nowrap">{state}</td>
                      </>
                    ) : (
                      <>
                        <td className="nowrap">{kinds[a.kind]}</td>
                        <td className="nowrap">{state}</td>
                        <td>{when}</td>
                      </>
                    )}
                    <td className="nowrap">
                      <div className="row-links">
                        <RowLink disabled={busy || showForm} onClick={() => run(() => open(a.id))}>
                          详情
                        </RowLink>
                        {(publicationManagement || noticeManagement) && a.status === "draft" && (
                          <>
                            {canEdit && (
                              <RowLink
                                disabled={busy || !!batchPending}
                                onClick={() => run(async () => editDraft(await getDetail(a.id)))}
                              >
                                修改
                              </RowLink>
                            )}
                            {canDelete && (
                              <RowLink
                                danger
                                disabled={busy || !!batchPending}
                                onClick={() =>
                                  setBatchPending({
                                    action: "delete",
                                    items: [{ id: a.id, version: a.version }],
                                  })
                                }
                              >
                                删除
                              </RowLink>
                            )}
                            {canPublish && (
                              <RowLink
                                disabled={busy || !!batchPending}
                                onClick={() =>
                                  setBatchPending({
                                    action: "publish",
                                    items: [{ id: a.id, version: a.version }],
                                  })
                                }
                              >
                                {noticeManagement ? "推送" : "发布"}
                              </RowLink>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!items.length && <p className="empty">暂无可查看内容</p>}
        </div>
        <Pager
          page={page}
          pageSize={pageSize}
          total={total}
          busy={busy || listLoading}
          onPage={setPage}
          onPageSize={
            publicationManagement || noticeManagement
              ? (size) => {
                  setPageSize(size);
                  setPage(1);
                }
              : undefined
          }
        />
      </section>
      {noticeManagement && (
        <div
          className="record-pane"
          hidden={!showRecipientRecords || !!detail || showForm}
        >
          {showRecipientRecords && !detail && error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <NoticeRecords
            active={showRecipientRecords}
            onBack={() => {
              setShowRecipientRecords(false);
              setError("");
            }}
            refreshKey={recordsVersion}
            manage
            onOpen={(id) => run(() => open(id))}
          />
        </div>
      )}
      {role === "operator" && !operatorNotice && (
        <div hidden={!!detail || showForm}>
          <NoticeRecords
            refreshKey={recordsVersion}
            manage={false}
            onOpen={(id) => run(() => open(id))}
          />
        </div>
      )}
      {detail && (
        <div
          className="panel business-record-detail record-detail application-detail"
          hidden={showForm}
        >
          <div className="panel-title">
            <div>
              <h2>{detail.title}</h2>
              {operatorReading ? (
                <p>
                  发布时间：
                  {detail.published_at
                    ? new Date(detail.published_at).toLocaleString("zh-CN", {
                        timeZone: "Asia/Shanghai",
                      })
                    : "未发布"}
                  {" · "}发布来源：福州市充电监管平台
                </p>
              ) : (
                <p>
                  {kinds[detail.kind]} · {statuses[detail.status]} · V
                  {detail.version}
                </p>
              )}
              {detail.portal_public && (
                <p className="portal-consent">
                  已选择门户公开：发布且到时后，正文及全部附件对匿名访客开放；撤下后停止访问。
                </p>
              )}
            </div>
            <div className="action-row view-heading-actions">
              <button
                className="outline"
                disabled={busy}
                aria-label="关闭内容详情"
                onClick={() => {
                  if (!canLeave()) return;
                  setDetail(null);
                  setReplyOpen(false);
                  setReplyFiles([]);
                  setReply("");
                  setReplyDocument(null);
                  setReplyContact("");
                  setReplyPhone("");
                }}
              >
                返回
              </button>
              {operatorReading && canReply && detail.kind === "notice" && (
                <button
                  className="primary"
                  disabled={busy || replyOpen}
                  onClick={() => {
                    setReplyOpen(true);
                    requestAnimationFrame(() =>
                      document
                        .getElementById("notice-reply-form")
                        ?.scrollIntoView({ block: "start", behavior: "smooth" }),
                    );
                  }}
                >
                  回复
                </button>
              )}
            </div>
          </div>
          <div
            className={
              manage
                ? "detail-grid content-managing"
                : "detail-grid content-reading"
            }
          >
            <div>
              {!operatorReading && (
                // Prototype hSzUzWW1H / qaKWgeHCI: 通知信息 then 通知内容 and 回复内容.
                <section className="review-block content-facts" aria-label="内容信息">
                  <h3>{detail.kind === "notice" ? "通知信息" : "公告信息"}</h3>
                  <dl className="review-facts">
                    <div>
                      <dt>{detail.kind === "notice" ? "通知名称" : "公告名称"}</dt>
                      <dd>{detail.title}</dd>
                    </div>
                    <div>
                      <dt>{detail.kind === "notice" ? "推送时间" : "发布时间"}</dt>
                      <dd>
                        {detail.published_at
                          ? new Date(detail.published_at).toLocaleString("zh-CN", {
                              timeZone: "Asia/Shanghai",
                              hour12: false,
                            })
                          : "未发布"}
                      </dd>
                    </div>
                    {detail.kind === "notice" && (
                      <div>
                        <dt>推送运营商</dt>
                        <dd>
                          {detail.deliveries.length
                            ? [...new Set(detail.deliveries.map((row) => row.operator_name))].join("、")
                            : "—"}
                        </dd>
                      </div>
                    )}
                    <div>
                      <dt>状态</dt>
                      <dd>{statuses[detail.status]}</dd>
                    </div>
                  </dl>
                </section>
              )}
              {!operatorReading && (
                <h3 className="content-section-title">
                  {detail.kind === "notice" ? "通知内容" : "公告内容"}
                </h3>
              )}
              <RichContent
                document={detail.rich_document ?? null}
                body={detail.body}
                articleId={detail.id}
                manage={manage}
              />
              {!!detail.attachments.length && (
                <section className="article-assets">
                  <h3>内容附件</h3>
                  {detail.attachments.map((asset) => (
                    <div className="material-row" key={asset.id}>
                      <a
                        href={`/api/v1/content/${detail.id}/attachments/${asset.id}?manage=${manage}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {asset.filename}
                      </a>
                      <small>
                        {Math.ceil(asset.size / 1024)}KB ·{" "}
                        {asset.frozen ? "发布已冻结" : "草稿附件"}
                      </small>
                    </div>
                  ))}
                </section>
              )}
              {(detail.kind === "notice" || detail.replies.length > 0) && (
                <>
                  {!!detail.deliveries.length && !operatorReading && (
                    <details className="review-history content-deliveries">
                      <summary>推送记录（{detail.deliveries.length}）</summary>
                      <h3>逐企业站内记录</h3>
                      <p className="muted">
                        企业名称与联系人在发布操作时留存；未接入短信或邮件通道。
                      </p>
                      <div className="table-wrap">
                        <table className="notice-delivery-table">
                          <thead>
                            <tr>
                              <th>企业（发布快照）</th>
                              <th>计划生效时间</th>
                              <th>站内状态</th>
                              <th>回复情况</th>
                              <th>企业联系人（发布快照）</th>
                            </tr>
                          </thead>
                          <tbody>
                            {detail.deliveries.map((row) => (
                              <tr key={row.id}>
                                <td>
                                  {row.operator_name}
                                  <small>
                                    记录 #{row.id} · 发布V
                                    {row.publication_version}
                                  </small>
                                </td>
                                <td>
                                  {new Date(row.scheduled_at).toLocaleString(
                                    "zh-CN",
                                    { timeZone: "Asia/Shanghai" },
                                  )}
                                </td>
                                <td>
                                  {
                                    {
                                      scheduled: "定时待生效",
                                      visible: "站内可见",
                                      withdrawn: "已撤下",
                                    }[row.state]
                                  }
                                </td>
                                <td>
                                  {row.reply_count}条回复
                                  {row.latest_reply_at && (
                                    <small>
                                      {new Date(
                                        row.latest_reply_at,
                                      ).toLocaleString("zh-CN", {
                                        timeZone: "Asia/Shanghai",
                                      })}
                                    </small>
                                  )}
                                </td>
                                <td>
                                  {row.contacts.length
                                    ? row.contacts.map((c, i) => (
                                        <small key={i}>
                                          {c.name ?? "未留存"} ·{" "}
                                          {c.phone ?? "未留存"}
                                        </small>
                                      ))
                                    : "未留存"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </details>
                  )}
                  {detail.kind === "notice" && !detail.deliveries.length && !operatorReading && (
                    <p className="muted">
                      此通知未留存逐企业记录，不补造历史推送结果。
                    </p>
                  )}
                  <h3>{operatorReading ? "回复记录" : "回复内容"}</h3>
                  {detail.replies?.map((r) => (
                    <article className="timeline notice-reply" key={r.id}>
                      <b>{r.operator_name}</b>
                      <dl className="reply-facts">
                        <div>
                          <dt>回复联系人</dt>
                          <dd>{r.contact_name ?? "未留存"}</dd>
                        </div>
                        <div>
                          <dt>回复联系方式</dt>
                          <dd>{r.contact_phone ?? "未留存"}</dd>
                        </div>
                        <div>
                          <dt>回复时间</dt>
                          <dd>
                            {new Date(r.created_at).toLocaleString("zh-CN", {
                              timeZone: "Asia/Shanghai",
                              hour12: false,
                            })}
                          </dd>
                        </div>
                        <div>
                          <dt>提交账号</dt>
                          <dd>{r.actor_name}</dd>
                        </div>
                      </dl>
                      <RichContent
                        document={r.rich_document ?? null}
                        body={r.body}
                        articleId={detail.id}
                        manage={manage}
                        imageSource={(id) =>
                          r.images.some((image) => image.id === id)
                            ? `/api/v1/content/${detail.id}/replies/${r.id}/images/${id}?manage=${manage}`
                            : undefined
                        }
                      />
                      {!!r.images?.length && (
                        <div className="reply-gallery">
                          {r.images.map((image) => {
                            const url = `/api/v1/content/${detail.id}/replies/${r.id}/images/${image.id}?manage=${manage}`;
                            // Direct private image requests preserve cookies and avoid a shared image-optimizer cache.
                            return (
                              <a
                                key={image.id}
                                href={url}
                                target="_blank"
                                rel="noreferrer"
                              >
                                <img
                                  src={url}
                                  alt={`回复图片：${image.filename}`}
                                  loading="lazy"
                                />
                                <small>{image.filename}</small>
                              </a>
                            );
                          })}
                        </div>
                      )}
                      <small>
                        {new Date(r.created_at).toLocaleString("zh-CN")}
                      </small>
                    </article>
                  ))}
                  {!detail.replies?.length && <p className="muted">暂无回复</p>}
                  {canReply &&
                    role === "operator" &&
                    detail.kind === "notice" &&
                    replyOpen && (
                      <section id="notice-reply-form" className="notice-reply-form" aria-label="回复通知">
                        <div className="notice-reply-form-head">
                          <h3>回复通知</h3>
                          <button
                            type="button"
                            className="outline"
                            disabled={busy}
                            onClick={() => {
                              if (!canLeave()) return;
                              setReplyOpen(false);
                              setReply("");
                              setReplyDocument(null);
                              setReplyFiles([]);
                              setReplyContact("");
                              setReplyPhone("");
                            }}
                          >
                            取消回复
                          </button>
                        </div>
                        <div>
                          <p>通知回复</p>
                          <RichEditor
                            label="通知回复"
                            document={replyDocument}
                            body={reply}
                            articleId={null}
                            disabled={busy}
                            images={replyFiles.map((image) => ({
                              id: image.id,
                              url: image.url,
                              label: image.file.name,
                            }))}
                            onChange={(document, plain) => {
                              setReplyDocument(document);
                              setReply(plain);
                            }}
                          />
                          <small
                            className={reply.length > 4000 ? "error" : "muted"}
                          >
                            {reply.length}/4000 字；提交后留档。
                          </small>
                        </div>
                        <label>
                          回复联系人（可选，与联系方式同时填写）
                          <input
                            aria-label="回复联系人"
                            value={replyContact}
                            onChange={(e) => setReplyContact(e.target.value)}
                            maxLength={100}
                            disabled={busy}
                          />
                        </label>
                        <label>
                          回复联系方式
                          <input
                            aria-label="回复联系方式"
                            value={replyPhone}
                            onChange={(e) => setReplyPhone(e.target.value)}
                            maxLength={80}
                            disabled={busy}
                          />
                        </label>
                        <label>
                          回复图片（可选）
                          <FilePicker
                            aria-label="通知回复图片"
                            type="file"
                            accept="image/png,image/jpeg"
                            multiple
                            disabled={busy}
                            onChange={(e) => {
                              const files = Array.from(e.target.files ?? []);
                              e.target.value = "";
                              if (
                                files.some(
                                  (file) =>
                                    file.size > 5 * 1024 * 1024 ||
                                    !["image/png", "image/jpeg"].includes(
                                      file.type,
                                    ),
                                )
                              ) {
                                setError(
                                  "回复图片仅支持PNG/JPG，单张不超过5MiB",
                                );
                                return;
                              }
                              if (files.length + replyFiles.length > 10) {
                                setError("每条回复最多10张图片");
                                return;
                              }
                              setError("");
                              setReplyFiles([
                                ...replyFiles,
                                ...files.map((file) => {
                                  const url = URL.createObjectURL(file);
                                  replyObjectUrls.current.add(url);
                                  return {
                                    id: replyImageSequence.current++,
                                    file,
                                    url,
                                  };
                                }),
                              ]);
                            }}
                          />
                        </label>
                        <p className="muted">
                          正文与图片一次提交，提交后留档；最多10张，每张5MiB，仅PNG/JPG。
                        </p>
                        {replyFiles.map((file, index) => (
                          <div className="material-row" key={file.id}>
                            <span>
                              {file.file.name} ·{" "}
                              {Math.ceil(file.file.size / 1024)}
                              KB（未提交）
                            </span>
                            <button
                              className="outline"
                              disabled={busy}
                              onClick={() => {
                                setReplyDocument(
                                  replyImages(replyDocument, (id) =>
                                    id === file.id ? null : id,
                                  ),
                                );
                                setReplyFiles(
                                  replyFiles.filter(
                                    (image) => image.id !== file.id,
                                  ),
                                );
                              }}
                            >
                              移除选图 {index + 1}
                            </button>
                          </div>
                        ))}
                        <button
                          className="outline"
                          disabled={
                            busy || !reply.trim() || reply.length > 4000
                          }
                          onClick={() => run(sendReply)}
                        >
                          提交通知回复
                        </button>
                      </section>
                    )}
                </>
              )}
            </div>
            {manage && (
              <div>
                {((detail.status === "draft" &&
                  (canEdit || canPublish || canDelete)) ||
                  (detail.status === "published" && canWithdraw)) && (
                  <h3>发布处理</h3>
                )}
                {detail.status === "draft" && (
                  <>
                    {canDelete && (
                      <button
                        className="outline"
                        disabled={busy || showForm}
                        onClick={() =>
                          setBatchPending({
                            action: "delete",
                            items: [{ id: detail.id, version: detail.version }],
                          })
                        }
                      >
                        删除此草稿
                      </button>
                    )}
                    {canEdit && (
                      <button
                        className="outline"
                        disabled={busy}
                        onClick={() => editDraft(detail)}
                      >
                        编辑草稿正文
                      </button>
                    )}
                    {canPublish && (!detail.portal_public || canPublic) && (
                      <>
                        <label>
                          发布时间（北京，留空立即发布）
                          <input
                            type="datetime-local"
                            aria-label="内容发布时间"
                            value={publishAt}
                            onChange={(e) => setPublishAt(e.target.value)}
                          />
                        </label>
                        <button
                          className="outline"
                          disabled={busy || showForm}
                          onClick={() => act("publish")}
                        >
                          发布内容
                        </button>
                      </>
                    )}
                  </>
                )}
                {canWithdraw && detail.status === "published" && (
                  <button
                    className="outline"
                    disabled={busy}
                    onClick={() => act("withdraw")}
                  >
                    撤下内容
                  </button>
                )}
                <h3>操作记录</h3>
                {detail.history?.map((h, i) => (
                  <article className="timeline" key={i}>
                    <b>
                      {{
                        create: "创建草稿",
                        edit: "修改草稿",
                        publish: "发布",
                        withdraw: "撤下",
                        delete: "删除草稿（保留历史）",
                        attachment_upload: "上传内容附件",
                        attachment_delete: "删除内容附件",
                      }[h.action] || h.action}
                    </b>
                    <p>{new Date(h.created_at).toLocaleString("zh-CN")}</p>
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
