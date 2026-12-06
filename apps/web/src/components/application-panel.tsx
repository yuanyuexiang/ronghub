"use client";
import { StationDirectory } from "./station-directory";
import { PageSizeAndJump } from "./page-size-and-jump";
import { StationDetail } from "./station-detail";
import { useBusinessView } from "./business-view-context";
import { useRecordFocus } from "./use-record-focus";
import {
  ApplicationEvidencePanel,
  type ApplicationReviewState,
} from "./application-evidence-panel";
import { usePageRefresh } from "./page-refresh";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability } from "./permissions";
import { StationPicker } from "./station-picker";
import { QueryBar, RecordListSummary, RowLink, TableToolbar } from "./list-kit";
import { AccessProgress } from "./access-progress";
import { AccessReview } from "./access-review";
import { DraftEditor } from "./draft-editor";
import { Attachments } from "./attachments";
import { useCallback, useEffect, useState, useRef, FormEvent } from "react";
type Application = ApiSchemas["StationApplicationDetail"];
type Query = {
  q: string;
  status: string;
  kind: string;
  application_id: string;
  station_id: string;
  submitted_from: string;
  submitted_to: string;
  materials: string;
  page: number;
};
const initialQuery: Query = {
  q: "",
  status: "",
  kind: "",
  application_id: "",
  station_id: "",
  submitted_from: "",
  submitted_to: "",
  materials: "",
  page: 1,
};
type StationEntry = { id: number; name: string; kind: string };

function applicationFilters(query: Query) {
  return {
    q: query.q,
    status: query.status,
    kind: query.kind,
    station_id: query.station_id ? Number(query.station_id) : undefined,
    application_id: query.application_id
      ? Number(query.application_id)
      : undefined,
    submitted_from: query.submitted_from || undefined,
    submitted_to: query.submitted_to || undefined,
    materials: (query.materials || undefined) as "uploaded" | "missing" | undefined,
  };
}

function applicationExportUrl(query: Query) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(applicationFilters(query))) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  return `/api/v1/applications/export?${params}`;
}

function submissionLabel(value: string | null) {
  return value
    ? new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "无提交记录";
}

const text = (value: unknown, fallback: string) =>
  typeof value === "string" && value ? value : fallback;
const kinds: Record<string, string> = {
  access: "场站接入",
  acceptance: "竣工验收",
  commission: "投运申请",
  decommission: "核销申请",
  change: "信息变更",
};
const statuses: Record<string, string> = {
  draft: "草稿",
  submitted: "待审核",
  rejected: "已驳回",
  approved: "已通过",
  withdrawn: "已撤回",
};
// Prototype VX2WaA7Ljjn names the operator's states 待提交 / 审核中.
const operatorStatuses: Record<string, string> = {
  ...statuses,
  draft: "待提交",
  submitted: "审核中",
};
const actions: Record<string, string> = {
  create: "创建申请",
  edit: "编辑申请",
  material_category: "材料分类更新",
  submit: "提交审核",
  withdraw: "撤回申请",
  approve: "审核通过",
  reject: "审核驳回",
};
export function ApplicationPanel({
  role,
  csrf,
  registerLeaveGuard,
  initialStation,
}: {
  role: string;
  csrf: string;
  registerLeaveGuard?: (guard: (() => boolean) | null) => void;
  initialStation?: StationEntry;
}) {
  const [creating, setCreating] = useState(false);
  const [profileStation, setProfileStation] = useState<number | null>(null);
  const [focusedStationName, setFocusedStationName] = useState(
    initialStation?.name ?? "",
  );
  const [draftStation, setDraftStation] = useState<StationEntry>();
  const [focusMaterial, setFocusMaterial] = useState(false);
  // The list's 提交审核 opens the detail at its submission check (prototype VX2WaA7Ljjn).
  const [focusSubmit, setFocusSubmit] = useState(false);
  const materialsHeading = useRef<HTMLDivElement>(null);
  const materialsChanged = useRef(false);
  const stationEntryHandled = useRef(false);
  const operationEntry = useRef<{ stationId: string; kind: string } | null>(
    null,
  );
  const [applicationView, setApplicationView] = useBusinessView("all");
  const canSource = useCapability("stations.read");
  const stationWorkflow = role === "regulator" && canSource;
  const operation = useRef(
    ["commission", "decommission"].includes(applicationView),
  ).current;
  // A station row elsewhere (场站信息查询) hands over the review to open directly.
  const reviewEntry = role === "regulator" && initialStation ? initialStation : undefined;
  const [queueOpen, setQueueOpen] = useState(
    applicationView === "queue" || Boolean(reviewEntry),
  );
  const showDirectory = stationWorkflow && !queueOpen;
  const progressOnly = role === "operator" && applicationView === "progress";
  const operatorIntake = role === "operator" && !progressOnly;
  const [pageSize, setPageSize] = useState(operatorIntake ? 10 : 20);
  const canCreate = useCapability("applications.create"),
    canEdit = useCapability("applications.edit"),
    canMaterials = useCapability("applications.materials"),
    canSubmit = useCapability("applications.submit"),
    canWithdraw = useCapability("applications.withdraw"),
    canReview = useCapability("applications.review"),
    canExport = useCapability("applications.export");
  const [rows, setRows] = useState<ApiSchemas["StationApplicationRecord"][]>(
      [],
    ),
    [sid, setSid] = useState(""),
    [kind, setKind] = useState("access"),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [materialBusy, setMaterialBusy] = useState(false),
    [editorBusy, setEditorBusy] = useState(false),
    [detail, setDetail] = useState<Application | null>(null),
    [comment, setComment] = useState("");
  const [editorDirty, setEditorDirty] = useState(false);
  const [leaveRequested, setLeaveRequested] = useState(false);
  const hasUnsaved = editorDirty || !!comment.trim();
  useEffect(() => {
    if (!hasUnsaved) setLeaveRequested(false);
  }, [hasUnsaved]);
  useEffect(() => {
    registerLeaveGuard?.(
      () =>
        !(busy || materialBusy || editorBusy) &&
        (!hasUnsaved ||
          window.confirm("当前申请有未保存的修改或处理意见，确定离开此模块？")),
    );
    return () => registerLeaveGuard?.(null);
  }, [hasUnsaved, busy, materialBusy, editorBusy, registerLeaveGuard]);
  useEffect(() => {
    if (!hasUnsaved && !busy && !materialBusy && !editorBusy) return;
    const protect = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [hasUnsaved, busy, materialBusy, editorBusy]);
  function closeDetail() {
    setDetail(null);
    ++detailSequence.current;
    setLeaveRequested(false);
    setEditorDirty(false);
    setComment("");
    setError("");
    if (materialsChanged.current) {
      materialsChanged.current = false;
      load().catch((e) => setError(e.message));
    }
  }
  function requestClose() {
    if (busy || materialBusy || editorBusy) return;
    if (hasUnsaved) setLeaveRequested(true);
    else closeDetail();
  }
  const workspaceRef = useRecordFocus(
    creating ? -1 : detail?.id,
    showDirectory ? "stations" : "applications",
  );
  useEffect(() => {
    if (!detail || !focusMaterial || !materialsHeading.current) return;
    materialsHeading.current.focus({ preventScroll: true });
    materialsHeading.current.scrollIntoView({ block: "center" });
    setFocusMaterial(false);
  }, [detail, focusMaterial]);
  useEffect(() => {
    if (!detail || !focusSubmit) return;
    const target = document.getElementById("application-submit");
    target?.scrollIntoView({ block: "center" });
    if (target && !(target as HTMLButtonElement).disabled) target.focus({ preventScroll: true });
    setFocusSubmit(false);
  }, [detail, focusSubmit]);
  const [materialRevision, setMaterialRevision] = useState(0);
  const [review, setReview] = useState<ApplicationReviewState | null>(null);
  const initialViewQuery = {
    ...initialQuery,
    station_id: initialStation ? String(initialStation.id) : "",
    kind: reviewEntry
      ? reviewEntry.kind
      : ["all", "progress", "queue"].includes(applicationView)
        ? ""
        : applicationView,
    status: applicationView === "queue" ? "submitted" : "",
  };
  const [query, setQuery] = useState(initialViewQuery),
    [draft, setDraft] = useState(initialViewQuery);
  const chooseProgressStation = useCallback(
    (station_id: string) => setDraft((current) => ({ ...current, station_id })),
    [],
  );
  const [total, setTotal] = useState(0),
    [listLoading, setListLoading] = useState(true);
  const listSequence = useRef(0),
    detailSequence = useRef(0);
  const queryRef = useRef(query);
  queryRef.current = query;
  async function load(target = queryRef.current) {
    const sequence = ++listSequence.current;
    setListLoading(true);
    setRows([]);
    try {
      const { data, error } = await typedApi.GET("/api/v1/applications", {
        cache: "no-store",
        params: {
          query: {
            ...applicationFilters(target),
            page: target.page,
            page_size: pageSize,
          },
        },
      });
      if (sequence !== listSequence.current) return;
      if (!data) throw new Error(apiError(error, "申请加载失败"));
      const lastPage = Math.max(1, Math.ceil(data.total / data.page_size));
      if (target.page > lastPage) {
        setQuery({ ...target, page: lastPage });
        return;
      }
      setRows(data.items);
      setTotal(data.total);
      const operation = operationEntry.current;
      if (
        operation?.stationId === target.station_id &&
        operation.kind === target.kind
      ) {
        operationEntry.current = null;
        const pending = data.items.find((row) => row.status === "submitted");
        if (pending) void open(pending.id);
      }
      if (initialStation && !stationEntryHandled.current) {
        stationEntryHandled.current = true;
        if (reviewEntry && target.station_id === String(reviewEntry.id)) {
          const pending = data.items.find((row) => row.status === "submitted");
          if (pending) void open(pending.id);
        } else if (target.station_id === String(initialStation.id)) {
          const active = data.items.find((row) =>
            ["draft", "submitted", "rejected"].includes(row.status),
          );
          if (active) void open(active.id);
          else startDraft(initialStation);
        }
      }
    } catch (error) {
      if (sequence === listSequence.current) throw error;
    } finally {
      if (sequence === listSequence.current) setListLoading(false);
    }
  }
  const pageRefreshRevision = usePageRefresh();
  useEffect(() => {
    if (showDirectory) return;
    setError("");
    load(query).catch((e) =>
      setError(e instanceof Error ? e.message : "申请加载失败"),
    );
    return () => {
      ++listSequence.current;
    };
  }, [query, pageSize, pageRefreshRevision, showDirectory]);
  function search(event: FormEvent) {
    event.preventDefault();
    if (busy || materialBusy || editorBusy) return;
    setDetail(null);
    ++detailSequence.current;
    setQuery({ ...draft, page: 1 });
  }
  function startDraft(station?: StationEntry) {
    setDraftStation(station);
    setSid(station ? String(station.id) : "");
    setKind(station?.kind || query.kind || "access");
    setError("");
    setCreating(true);
  }
  async function create() {
    if (busy || materialBusy || editorBusy || !sid) return;
    setBusy(true);
    setError("");
    try {
      const { data, error } = await typedApi.POST("/api/v1/applications", {
        headers: { "x-csrf-token": csrf },
        body: {
          station_id: Number(sid),
          kind,
          payload: {},
        },
      });
      if (!data) throw new Error(apiError(error, "创建申请失败"));
      setDraft(initialQuery);
      setQuery({ ...initialQuery });
      setSid("");
      const opened = await open(data.id);
      setCreating(false);
      if (!opened) {
        setError(
          `草稿 APP-${data.id} 已创建。详情暂时无法读取，请从申请列表打开。`,
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建失败");
    } finally {
      setBusy(false);
    }
  }
  async function open(id: number, focusOn: boolean | "submit" = false) {
    const focusOnMaterials = focusOn === true;
    setFocusSubmit(focusOn === "submit");
    if (materialBusy) return;
    const sequence = ++detailSequence.current;
    setError("");
    try {
      const { data, error } = await typedApi.GET(
        "/api/v1/applications/{application_id}",
        {
          cache: "no-store",
          params: { path: { application_id: id } },
        },
      );
      if (sequence !== detailSequence.current) return;
      if (!data) throw new Error(apiError(error, "无法读取申请详情"));
      setDetail(data);
      setFocusMaterial(focusOnMaterials);
      setComment("");
      return true;
    } catch (e) {
      if (sequence === detailSequence.current)
        setError(e instanceof Error ? e.message : "请求失败");
    }
  }
  async function act(action: string, note = comment): Promise<string | null> {
    if (!detail || busy || materialBusy || editorBusy) return "当前申请正在处理中";
    if (action === "submit" && editorDirty) {
      setError("请先保存申请信息后再提交");
      return "请先保存申请信息后再提交";
    }
    const selectedSequence = detailSequence.current;
    setBusy(true);
    try {
      const { data, error } = await typedApi.POST(
        "/api/v1/applications/{application_id}/actions",
        {
          params: { path: { application_id: detail.id } },
          headers: { "x-csrf-token": csrf },
          body: {
            action,
            version: detail.version,
            comment: note,
            review_token:
              action === "submit" &&
              review?.applicationId === detail.id &&
              review.version === detail.version &&
              review.revision === materialRevision
                ? review.token
                : null,
          },
        },
      );
      if (!data) throw new Error(apiError(error, "处理失败"));
      await load();
      if (detailSequence.current === selectedSequence) await open(detail.id);
      return null;
    } catch (e) {
      const message = e instanceof Error ? e.message : "处理失败";
      setError(message);
      setMaterialRevision((old) => old + 1);
      return message;
    } finally {
      setBusy(false);
    }
  }
  const renderedDetailSequence = detailSequence.current;
  useEffect(
    () => () => {
      ++detailSequence.current;
    },
    [],
  );
  return (
    <section ref={workspaceRef} className="business-stack">
      {stationWorkflow && (
        <div className="record-pane" hidden={!showDirectory}>
          <StationDirectory
            onOpen={setProfileStation}
            csrf={csrf}
            multidimensional
            actionMode={operation ? "operation" : "access"}
            actions={
              <button
                type="button"
                className="outline"
                onClick={() => setQueueOpen(true)}
              >
                查看申请记录
              </button>
            }
            onApplication={(station_id, name, kind) => {
              const next = {
                ...initialQuery,
                station_id: String(station_id),
                kind,
              };
              // Every row review opens the station's pending application directly.
              operationEntry.current = { stationId: String(station_id), kind };
              setFocusedStationName(name);
              setDraft(next);
              setQuery(next);
              setQueueOpen(true);
            }}
          />
          {profileStation !== null && (
            <StationDetail
              stationId={profileStation}
              onClose={() => setProfileStation(null)}
            />
          )}
        </div>
      )}
      <section className="panel application-workspace" hidden={showDirectory}>
        {operatorIntake && profileStation !== null && (
          <StationDetail
            stationId={profileStation}
            onClose={() => setProfileStation(null)}
          />
        )}
        {creating && (
          <div className="record-detail">
            <div className="panel-title">
              <h2>
                {kind === "change"
                  ? "新增场站变更申请"
                  : kind === "acceptance"
                    ? "新增竣工验收申请"
                    : "新增接入申请"}
              </h2>
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={() => {
                  setCreating(false);
                  setError("");
                }}
              >
                返回申请列表
              </button>
            </div>
            <form
              className="business-form"
              onSubmit={(event) => {
                event.preventDefault();
                void create();
              }}
            >
              <StationPicker
                label="申请场站"
                value={sid}
                onChange={setSid}
                initialOption={draftStation}
              />
              <label>
                申请类型
                <select
                  aria-label="申请类型"
                  value={kind}
                  onChange={(event) => setKind(event.target.value)}
                  disabled={busy}
                >
                  {Object.entries(kinds).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <button className="primary" disabled={busy || !sid}>
                新建草稿
              </button>
            </form>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </div>
        )}
        {progressOnly && !detail && !creating && (
          <AccessProgress
            initialStation={
              initialStation ? { id: initialStation.id, name: initialStation.name } : undefined
            }
            onHandle={(id) => {
              setApplicationView("all");
              void open(id);
            }}
          />
        )}
        <div className="record-pane record-list" hidden={!!detail || creating || progressOnly}>
          {focusedStationName && query.station_id && (
            <p className="progress-readonly-note">
              当前筛选场站：{focusedStationName}
            </p>
          )}

          <div className="panel-title">
            <div>
              <h2>
                {applicationView === "progress"
                  ? "场站接入进展查看"
                  : role === "operator"
                    ? "我的场站申请"
                    : "场站申请审核"}
              </h2>
            </div>
            {stationWorkflow && (
              <button
                type="button"
                className="outline"
                onClick={() => {
                  setFocusedStationName("");
                  setDraft(initialViewQuery);
                  setQuery({ ...initialViewQuery });
                  setQueueOpen(false);
                }}
              >
                返回场站列表
              </button>
            )}
            <div className="action-row view-heading-actions">
              <RecordListSummary total={listLoading || error ? undefined : total} />
              {progressOnly &&
                query.station_id &&
                query.page === 1 &&
                !listLoading &&
                !error &&
                rows[0] && (
                  <button
                    type="button"
                    className="outline"
                    disabled={busy || materialBusy}
                    onClick={() => void open(rows[0].id)}
                  >
                    查看该场站最近匹配进展
                  </button>
                )}
              {canExport && !listLoading && !error && !operatorIntake && (
                <a className="outline" href={applicationExportUrl(query)}>
                  导出申请清单
                </a>
              )}
              {false && (
                <button
                  type="button"
                  className="primary"
                  disabled={busy || materialBusy || editorBusy || listLoading}
                  onClick={() => {
                    const selected =
                      String(initialStation?.id) === query.station_id
                        ? initialStation
                        : undefined;
                    startDraft(selected);
                  }}
                >
                  新增接入申请
                </button>
              )}
            </div>
          </div>
          {operatorIntake ? (
            <QueryBar
              busy={busy || materialBusy || editorBusy || listLoading}
              searchLabel="查询申请"
              resetLabel="重置申请筛选"
              moreLabel="更多筛选"
              onSearch={() => {
                if (busy || materialBusy || editorBusy) return;
                setDetail(null);
                ++detailSequence.current;
                setQuery({ ...draft, page: 1 });
              }}
              onReset={() => {
                setFocusedStationName("");
                setDraft(initialQuery);
                setQuery({ ...initialQuery });
                setDetail(null);
                ++detailSequence.current;
              }}
              more={
                <>
                  <label>
                    资料上传
                    <select
                      aria-label="筛选资料上传"
                      value={draft.materials}
                      onChange={(e) => setDraft({ ...draft, materials: e.target.value })}
                    >
                      <option value="">全部</option>
                      <option value="uploaded">已上传</option>
                      <option value="missing">未上传</option>
                    </select>
                  </label>
                  <label>
                    申请类型
                    <select
                      aria-label="筛选申请类型"
                      value={draft.kind}
                      onChange={(e) => setDraft({ ...draft, kind: e.target.value })}
                    >
                      <option value="">全部类型</option>
                      {Object.entries(kinds).map(([key, label]) => (
                        <option key={key} value={key}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    申请编号
                    <input
                      aria-label="检索申请编号"
                      type="number"
                      min="1"
                      value={draft.application_id}
                      onChange={(e) => setDraft({ ...draft, application_id: e.target.value })}
                    />
                  </label>
                </>
              }
            >
              <label>
                申请状态
                <select
                  aria-label="筛选申请状态"
                  value={draft.status}
                  onChange={(e) => setDraft({ ...draft, status: e.target.value })}
                >
                  <option value="">全部状态</option>
                  {["draft", "submitted", "approved", "rejected", "withdrawn"].map((key) => (
                    <option key={key} value={key}>
                      {operatorStatuses[key]}
                    </option>
                  ))}
                </select>
              </label>
              <div className="query-range">
                <span className="query-range-label">提交时间</span>
                <input
                  type="date"
                  aria-label="申请提交开始日期"
                  value={draft.submitted_from}
                  max={draft.submitted_to || "9999-12-30"}
                  onChange={(event) =>
                    setDraft({ ...draft, submitted_from: event.target.value })
                  }
                />
                <em>至</em>
                <input
                  type="date"
                  aria-label="申请提交结束日期"
                  value={draft.submitted_to}
                  min={draft.submitted_from || undefined}
                  max="9999-12-30"
                  onChange={(event) =>
                    setDraft({ ...draft, submitted_to: event.target.value })
                  }
                />
              </div>
              <label>
                场站名称
                <input
                  aria-label="检索申请场站或企业"
                  placeholder="请输入场站名称"
                  maxLength={150}
                  value={draft.q}
                  onChange={(e) => setDraft({ ...draft, q: e.target.value })}
                />
              </label>
            </QueryBar>
          ) : (
          <form className="application-filters" onSubmit={search}>
              {progressOnly && canSource && (
                <StationPicker
                  label="接入进展场站"
                  value={draft.station_id}
                  onChange={chooseProgressStation}
                  allowAll
                  compact
                />
              )}
              <label>
                {role === "operator" ? "场站名称" : "场站或企业名称"}
                <input
                  aria-label="检索申请场站或企业"
                  maxLength={150}
                  value={draft.q}
                  onChange={(e) => setDraft({ ...draft, q: e.target.value })}
                />
              </label>
              <label>
                申请编号
                <input
                  aria-label="检索申请编号"
                  type="number"
                  min="1"
                  value={draft.application_id}
                  onChange={(e) =>
                    setDraft({ ...draft, application_id: e.target.value })
                  }
                />
              </label>
              <label>
                申请类型
                <select
                  aria-label="筛选申请类型"
                  value={draft.kind}
                  onChange={(e) => setDraft({ ...draft, kind: e.target.value })}
                >
                  <option value="">全部类型</option>
                  {Object.entries(kinds).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                申请状态
                <select
                  aria-label="筛选申请状态"
                  value={draft.status}
                  onChange={(e) => setDraft({ ...draft, status: e.target.value })}
                >
                  <option value="">全部状态</option>
                  {Object.entries(statuses).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                提交日期起（北京）
                <input
                  type="date"
                  value={draft.submitted_from}
                  max={draft.submitted_to || "9999-12-30"}
                  onChange={(event) =>
                    setDraft({ ...draft, submitted_from: event.target.value })
                  }
                />
              </label>
              <label>
                提交日期止（北京）
                <input
                  type="date"
                  value={draft.submitted_to}
                  min={draft.submitted_from || undefined}
                  max="9999-12-30"
                  onChange={(event) =>
                    setDraft({ ...draft, submitted_to: event.target.value })
                  }
                />
              </label>
              <button
                className="primary"
                disabled={busy || materialBusy || editorBusy || listLoading}
              >
                查询申请
              </button>
              <button
                type="button"
                className="outline"
                disabled={busy || materialBusy || editorBusy || listLoading}
                onClick={() => {
                  setFocusedStationName("");
                  setDraft(initialQuery);
                  setQuery({ ...initialQuery });
                  setDetail(null);
                  ++detailSequence.current;
                }}
              >
                重置申请筛选
              </button>
            </form>
          )}
          {listLoading && (
            <p className="empty" role="status">
              正在加载申请…
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {operatorIntake && (
            <TableToolbar>
              {canCreate && (
                <button
                  type="button"
                  className="primary"
                  disabled={busy || materialBusy || editorBusy || listLoading}
                  onClick={() => {
                    const selected =
                      String(initialStation?.id) === query.station_id
                        ? initialStation
                        : undefined;
                    startDraft(selected);
                  }}
                >
                  新增接入申请
                </button>
              )}
              {canExport && !listLoading && !error && (
                <a className="primary export-link" href={applicationExportUrl(query)}>
                  导出申请清单
                </a>
              )}
            </TableToolbar>
          )}
          <div className="table-wrap" role="region" aria-label="场站申请列表" tabIndex={0}>
            <table className={operatorIntake ? "fit-table" : "aligned-records"}>
              <thead>
                <tr>
                  {operatorIntake ? [
                    "申请编号",
                    "场站名称",
                    "申请类型",
                    "运营商",
                    "场站地址",
                    "申请资料",
                    "申请状态",
                    "提交时间",
                    "操作",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  )) : [
                    "申请编号",
                    role === "operator" ? "场站名称" : "场站 / 地址",
                    ...(operatorIntake ? ["场站地址", "运营商"] : []),
                    "申请类型",
                    role === "operator" ? "申请状态" : "状态",
                    operatorIntake ? "申请资料" : "当前上传材料",
                    role === "operator"
                      ? "提交时间（北京）"
                      : "最近提交时间（北京）",
                    "操作",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {operatorIntake && rows.map((a) => (
                  <tr key={a.id}>
                    <td>APP-{a.id}</td>
                    <td className="mid record-list-key">{a.station_name}</td>
                    <td>{kinds[a.kind]}</td>
                    <td className="mid">{a.operator_name}</td>
                    <td className="mid">{a.station_address || "未提供"}</td>
                    <td>
                      <em className={a.active_material_count ? "green" : "amber"}>
                        {a.active_material_count ? "已上传" : "未上传"}
                      </em>
                    </td>
                    <td>
                      <em className={a.status === "approved" ? "green" : a.status === "rejected" ? "red" : "amber"}>
                        {operatorStatuses[a.status]}
                      </em>
                    </td>
                    <td>{submissionLabel(a.last_submitted_at)}</td>
                    <td className="nowrap">
                      <div className="row-links">
                        <RowLink
                          disabled={busy || materialBusy || editorBusy}
                          onClick={() => void open(a.id)}
                        >
                          详情
                        </RowLink>
                        {canMaterials && ["draft", "rejected"].includes(a.status) && (
                          <RowLink
                            disabled={busy || materialBusy || editorBusy}
                            onClick={() => void open(a.id, true)}
                          >
                            上传资料
                          </RowLink>
                        )}
                        {["draft", "rejected"].includes(a.status) && (
                          <RowLink
                            disabled={busy || materialBusy || editorBusy}
                            onClick={() => void open(a.id, "submit")}
                          >
                            提交审核
                          </RowLink>
                        )}
                        {canSource && (
                          <RowLink
                            disabled={busy || materialBusy || editorBusy}
                            onClick={() => setProfileStation(a.station_id)}
                          >
                            场站管理
                          </RowLink>
                        )}
                        {canCreate && a.kind === "access" && a.status === "approved" && (
                          // Prototype Vs68hP1nx note: 接入变更 greys out while the station has an
                          // application in progress; 验收申请 also once acceptance has passed.
                          <>
                            <RowLink
                              disabled={
                                busy ||
                                materialBusy ||
                                editorBusy ||
                                listLoading ||
                                a.station_has_open_application
                              }
                              title={
                                a.station_has_open_application
                                  ? "该场站有审核中或未完成的申请"
                                  : undefined
                              }
                              onClick={() =>
                                startDraft({ id: a.station_id, name: a.station_name, kind: "change" })
                              }
                            >
                              接入变更
                            </RowLink>
                            <RowLink
                              disabled={
                                busy ||
                                materialBusy ||
                                editorBusy ||
                                listLoading ||
                                a.station_has_open_application ||
                                a.station_status !== "access_approved"
                              }
                              title={
                                a.station_status !== "access_approved"
                                  ? "竣工验收已通过"
                                  : a.station_has_open_application
                                    ? "该场站有审核中或未完成的申请"
                                    : undefined
                              }
                              onClick={() =>
                                startDraft({
                                  id: a.station_id,
                                  name: a.station_name,
                                  kind: "acceptance",
                                })
                              }
                            >
                              验收申请
                            </RowLink>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {!operatorIntake && rows.map((a) => (
                  <tr key={a.id}>
                    <td>APP-{a.id}</td>
                    <td>
                      <strong className="record-list-key">{a.station_name}</strong>
                      {role !== "operator" && (
                        <>
                          <small className="muted application-station-line">
                            {a.station_address || "地址未提供"}
                          </small>
                          <small className="muted application-station-line">
                            {a.operator_name}
                          </small>
                        </>
                      )}
                    </td>
                    {operatorIntake && (
                      <>
                        <td>{a.station_address || "未提供"}</td>
                        <td>{a.operator_name}</td>
                      </>
                    )}
                    <td>{kinds[a.kind]}</td>
                    <td>
                      <em
                        className={a.status === "approved" ? "green" : "amber"}
                      >
                        {statuses[a.status]}
                      </em>
                    </td>
                    <td>
                      {a.active_material_count
                        ? `已上传 ${a.active_material_count} 份`
                        : "未上传"}
                    </td>
                    <td>{submissionLabel(a.last_submitted_at)}</td>
                    <td>
                      <div className="record-row-actions row-links">
                        {role === "operator" &&
                          canMaterials &&
                          !progressOnly &&
                          ["draft", "rejected"].includes(a.status) && (
                            <RowLink
                              disabled={busy || materialBusy || editorBusy}
                              onClick={() => open(a.id, true)}
                            >
                              补充材料
                            </RowLink>
                          )}
                        <RowLink
                          disabled={busy || materialBusy || editorBusy}
                          onClick={() => open(a.id)}
                        >
                          {progressOnly
                            ? "查看进展"
                            : canReview && a.status === "submitted"
                              ? "审核"
                              : "详情"}
                        </RowLink>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!rows.length && !listLoading && !error && (
              <p className="empty">当前条件下没有申请记录</p>
            )}
          </div>
          <div className="action-row application-pagination">
            <button
              className="outline pager-step-text"
              disabled={
                busy ||
                materialBusy ||
                editorBusy ||
                listLoading ||
                query.page === 1
              }
              onClick={() => setQuery({ ...query, page: query.page - 1 })}
            >
              申请上一页
            </button>
            <span>
              申请第{query.page}页
            </span>
            <button
              className="outline pager-step-text"
              disabled={
                busy ||
                materialBusy ||
                editorBusy ||
                listLoading ||
                query.page * pageSize >= total
              }
              onClick={() => setQuery({ ...query, page: query.page + 1 })}
            >
              申请下一页
            </button>
            {operatorIntake && (
              <PageSizeAndJump
                page={query.page}
                pageSize={pageSize}
                total={total}
                busy={busy || materialBusy || editorBusy || listLoading}
                onPageChange={(page) => setQuery({ ...query, page })}
                onPageSizeChange={(size) => {
                  setPageSize(size);
                  setQuery({ ...query, page: 1 });
                }}
              />
            )}
          </div>
        </div>
        {detail && role !== "operator" && (
          <div
            className="application-detail record-detail"
            role="region"
            aria-label="申请详情工作区"
          >
            {error && (
              <p className="error application-list-note" role="alert">
                {error}
              </p>
            )}
            <AccessReview
              key={detail.id}
              detail={detail}
              canDecide={canReview && role === "regulator"}
              busy={busy}
              onClose={closeDetail}
              onDecide={(action, note) => act(action, note)}
            />
          </div>
        )}
        {detail && role === "operator" && (
          <div
            className="application-detail record-detail"
            role="region"
            aria-label="申请详情工作区"
          >
            {error && (
              <p className="error application-list-note" role="alert">
                {error}
              </p>
            )}
            {leaveRequested && (
              <div className="record-leave-warning" role="alert">
                <p>
                  申请信息或处理意见尚未保存。返回列表将放弃这些修改，已上传材料仍保留。
                </p>
                <button
                  className="outline"
                  onClick={() => setLeaveRequested(false)}
                >
                  继续编辑申请
                </button>
                <button className="outline" onClick={closeDetail}>
                  放弃修改并返回申请列表
                </button>
              </div>
            )}
            <div className="record-backline">
              <button
                className="outline"
                disabled={busy || materialBusy || editorBusy}
                onClick={requestClose}
              >
                ← 返回申请列表
              </button>
              <span>场站申请 / 申请详情</span>
            </div>
            <div className="panel-title">
              <div>
                <h2>
                  APP-{detail.id} · {kinds[detail.kind]}
                </h2>
                <p>
                  {statuses[detail.status]} · 记录版本 {detail.version}
                </p>
              </div>
              <button
                className="outline"
                disabled={busy || materialBusy || editorBusy}
                onClick={requestClose}
              >
                关闭详情
              </button>
            </div>
            {progressOnly && (
              <div className="progress-readonly-note">
                <p>
                  当前为进度查看，可核对申请资料和审核记录。需要补充或修改材料时，进入办理视图。
                </p>
                <button
                  className="outline"
                  onClick={() => setApplicationView("all")}
                >
                  前往接入申请办理
                </button>
              </div>
            )}
            <dl className="record-summary-grid">
              <div>
                <dt>申请场站</dt>
                <dd>{detail.station_name}</dd>
              </div>
              <div>
                <dt>运营商</dt>
                <dd>{detail.operator_name}</dd>
              </div>
              <div>
                <dt>最近提交时间（北京）</dt>
                <dd>{submissionLabel(detail.last_submitted_at)}</dd>
              </div>
            </dl>
            <div className="detail-grid application-review-layout">
              <div className="application-review-content">
                <h3 className="record-section-title">场站与送审资料</h3>
                <div className="application-evidence-container">
                  <ApplicationEvidencePanel
                    key={`evidence-${detail.id}`}
                    applicationId={detail.id}
                    version={detail.version}
                    status={detail.status}
                    revision={materialRevision}
                    onReview={setReview}
                  />
                </div>
                {canEdit &&
                  !progressOnly &&
                  role === "operator" &&
                  ["draft", "rejected"].includes(detail.status) && (
                    <DraftEditor
                      key={`${detail.id}-${detail.version}`}
                      application={detail}
                      csrf={csrf}
                      parentBusy={busy || materialBusy}
                      onBusy={setEditorBusy}
                      onDirty={setEditorDirty}
                      onSaved={async () => {
                        await load();
                        if (detailSequence.current === renderedDetailSequence)
                          await open(detail.id);
                      }}
                    />
                  )}
                <div
                  ref={materialsHeading}
                  tabIndex={-1}
                  role="region"
                  aria-label="申请材料办理"
                >
                  <Attachments
                    key={detail.id}
                    applicationId={detail.id}
                    version={detail.version}
                    parentBusy={busy || editorBusy}
                    onBusy={setMaterialBusy}
                    editable={
                      canMaterials &&
                      !progressOnly &&
                      role === "operator" &&
                      ["draft", "rejected"].includes(detail.status)
                    }
                    csrf={csrf}
                    categories={
                      review?.applicationId === detail.id
                        ? review.categories
                        : {}
                    }
                    onChanged={() => {
                      materialsChanged.current = true;
                      setMaterialRevision((old) => old + 1);
                    }}
                    applicationVersion={detail.version}
                  />
                </div>
                <section className="materials">
                  <h3>提交内容</h3>
                  <p>{text(detail.payload.note, "无申请说明")}</p>
                  {detail.kind === "change" && (
                    <p>
                      {detail.payload.name ? (
                        <>
                          历史拟变更名称：{text(detail.payload.name, "未填写")}
                          <br />
                        </>
                      ) : null}
                      拟变更地址：{text(detail.payload.address, "未填写")}
                    </p>
                  )}
                </section>
              </div>
              <div className="application-review-actions" hidden={progressOnly}>
                <h3>当前操作</h3>
                <p className="muted">
                  操作受角色、所属企业和记录状态共同约束。
                </p>
                {(canSubmit && ["draft", "rejected"].includes(detail.status)) ||
                (canWithdraw &&
                  ["draft", "submitted", "rejected"].includes(detail.status)) ? (
                  <label>
                    处理意见
                    <textarea
                      aria-label="处理意见"
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                      maxLength={2000}
                      placeholder="可填写提交或撤回说明"
                    />
                  </label>
                ) : (
                  <p className="muted">
                    当前记录无可执行操作，可查看材料和处理历史。
                  </p>
                )}
                {editorDirty && (
                  <p className="muted">
                    申请信息有未保存修改，请先保存后提交。
                  </p>
                )}
                <div className="action-row">
                  {canSubmit &&
                    role === "operator" &&
                    ["draft", "rejected"].includes(detail.status) && (
                      <button
                        disabled={
                          busy ||
                          materialBusy ||
                          editorBusy ||
                          editorDirty ||
                          (canSource &&
                            (!review ||
                              review.applicationId !== detail.id ||
                              review.version !== detail.version ||
                              review.revision !== materialRevision ||
                              review.busy ||
                              !review.token))
                        }
                        id="application-submit"
                        className="outline"
                        onClick={() => act("submit")}
                      >
                        提交审核
                      </button>
                    )}
                  {canWithdraw &&
                    role === "operator" &&
                    ["draft", "submitted", "rejected"].includes(
                      detail.status,
                    ) && (
                      <button
                        disabled={busy || materialBusy || editorBusy}
                        className="outline"
                        onClick={() => act("withdraw")}
                      >
                        撤回申请
                      </button>
                    )}
                </div>
                <h3>处理记录</h3>
                {detail.history?.map((h, i) => (
                  <article className="timeline" key={i}>
                    <b>{actions[h.action] || h.action}</b>
                    <p>{h.comment || "无补充意见"}</p>
                    <small>
                      {new Date(h.created_at).toLocaleString("zh-CN")}
                    </small>
                  </article>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>
    </section>
  );
}
