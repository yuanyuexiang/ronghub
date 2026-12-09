"use client";
import { StationDirectory } from "./station-directory";
import { PageSizeAndJump } from "./page-size-and-jump";
import { useBusinessView, useInboxTarget } from "./business-view-context";
import { useRecordFocus } from "./use-record-focus";
import {
  ApplicationEvidencePanel,
  sourceLabel,
  type ApplicationReviewState,
} from "./application-evidence-panel";
import { stationTypes } from "./station-map-types";
import { usePageRefresh } from "./page-refresh";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability } from "./permissions";
import { StationPicker } from "./station-picker";
import { QueryBar, RowLink, TableToolbar } from "./list-kit";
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
const emptyDraftFields = { contactName: "", contactPhone: "", note: "", address: "" };

function ApplicationFacts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="application-form-facts">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value || "未提供"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ApplicationPanel({
  role,
  username,
  csrf,
  registerLeaveGuard,
  initialStation,
  onBackToAccess,
  onOpenStation,
  onOpenInterface,
}: {
  role: string;
  username: string;
  csrf: string;
  registerLeaveGuard?: (guard: (() => boolean) | null) => void;
  initialStation?: StationEntry;
  onBackToAccess: () => void;
  onOpenStation: (id: number, opener: HTMLButtonElement) => void;
  onOpenInterface?: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [focusedStationName, setFocusedStationName] = useState(
    initialStation?.name ?? "",
  );
  const [draftStation, setDraftStation] = useState<StationEntry>();
  const [draftFields, setDraftFields] = useState(emptyDraftFields);
  const [stationProfile, setStationProfile] = useState<ApiSchemas["StationDetail"] | null>(null);
  const [stationProfileError, setStationProfileError] = useState("");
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
  const createDirty = creating && Object.values(draftFields).some((value) => value.trim());
  const hasUnsaved = editorDirty || !!comment.trim() || createDirty;
  useEffect(() => {
    if (!creating || !sid || !canSource) return;
    const controller = new AbortController();
    setStationProfileError("");
    typedApi.GET("/api/v1/stations/{station_id}", {
      cache: "no-store",
      signal: controller.signal,
      params: { path: { station_id: Number(sid) } },
    }).then(({ data, error }) => {
      if (controller.signal.aborted) return;
      if (data) setStationProfile(data);
      else setStationProfileError(apiError(error, "场站资料读取失败"));
    }).catch(() => {
      if (!controller.signal.aborted) setStationProfileError("场站资料读取失败");
    });
    return () => controller.abort();
  }, [creating, sid, canSource]);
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
    const submit = document.querySelector<HTMLButtonElement>("#application-submit");
    const target = submit?.disabled
      ? document.getElementById("application-actions-heading")
      : submit;
    target?.scrollIntoView({ block: "center" });
    target?.focus({ preventScroll: true });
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
          else if (canCreate) startDraft(initialStation);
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
    setDraftFields(emptyDraftFields);
    setStationProfile(null);
    setStationProfileError("");
    setSid(station ? String(station.id) : "");
    setKind(station?.kind || query.kind || "access");
    setError("");
    setCreating(true);
  }
  async function create(uploadMaterials = false) {
    if (busy || materialBusy || editorBusy || !sid) return;
    const { contactName, contactPhone, address, note } = draftFields;
    const name = contactName.trim();
    const phone = contactPhone.trim();
    if (Boolean(name) !== Boolean(phone)) {
      setError("申请联系人和联系方式需同时填写");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { data, error } = await typedApi.POST("/api/v1/applications", {
        headers: { "x-csrf-token": csrf },
        body: {
          station_id: Number(sid),
          kind,
          payload: {
            ...(name && phone ? { contact: { name, phone } } : {}),
            ...(note.trim() ? { note: note.trim() } : {}),
            ...(kind === "change" && address.trim() ? { address: address.trim() } : {}),
          },
        },
      });
      if (!data) throw new Error(apiError(error, "创建申请失败"));
      setDraft(initialQuery);
      setQuery({ ...initialQuery });
      setSid("");
      const opened = await open(data.id, uploadMaterials);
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
      setFocusSubmit(focusOn === "submit");
      setComment("");
      return true;
    } catch (e) {
      if (sequence === detailSequence.current)
        setError(e instanceof Error ? e.message : "请求失败");
    }
  }
  useInboxTarget("application", (id) => {
    setQueueOpen(true);
    void open(id);
  });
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
  const canSubmitDetail =
    operatorIntake && canSubmit && (detail?.status === "draft" || detail?.status === "rejected");
  const canWithdrawDetail =
    operatorIntake && canWithdraw &&
    (detail?.status === "draft" || detail?.status === "submitted" || detail?.status === "rejected");
  const hasDetailActions = canSubmitDetail || canWithdrawDetail;
  const history = detail?.history?.slice().reverse() ?? [];
  const applicationNote = text(detail?.payload.note, "无申请说明");
  const proposedName = detail?.kind === "change" ? text(detail.payload.name, "") : "";
  const proposedAddress = detail?.kind === "change" ? text(detail.payload.address, "") : "";
  const sourceStation = stationProfile && String(stationProfile.id) === sid ? stationProfile : null;
  const facilities = sourceStation?.facilities;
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
            onOpen={onOpenStation}
            csrf={csrf}
            multidimensional
            actionMode={operation ? "operation" : "access"}
            actions={operation && (
              <button
                type="button"
                className="outline"
                onClick={() => setQueueOpen(true)}
              >
                查看申请记录
              </button>
            )}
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
        </div>
      )}
      <section className="panel application-workspace" hidden={showDirectory}>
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
              <div className="action-row">
                <button
                  type="button"
                  className="outline"
                  disabled={busy}
                  onClick={() => {
                    if (createDirty && !window.confirm("申请表尚未保存，是否返回列表？")) return;
                    setCreating(false);
                    setError("");
                  }}
                >
                  返回申请列表
                </button>
                <button type="submit" form="station-application-form" className="primary" disabled={busy || !sid}>
                  {busy ? "保存中…" : "暂存草稿"}
                </button>
              </div>
            </div>
            <form
              id="station-application-form"
              className="station-application-form"
              onSubmit={(event) => {
                event.preventDefault();
                void create();
              }}
            >
              <section className="application-form-section">
                <h3>申请信息</h3>
                <label className="application-form-control">
                  申请类型
                  <select
                    value={kind}
                    onChange={(event) => setKind(event.target.value)}
                    disabled={busy}
                  >
                    {Object.entries(kinds).map(([key, label]) => (
                      <option key={key} value={key}>{label}</option>
                    ))}
                  </select>
                </label>
                <ApplicationFacts rows={[
                  ["提交人", username],
                  ["提交时间", "待提交"],
                  ["审核状态", "未提交"],
                ]} />
              </section>
              <section className="application-form-section">
                <h3>场站信息</h3>
                <div className="application-form-control">
                  <StationPicker
                    label="申请场站"
                    value={sid}
                    onChange={setSid}
                    initialOption={draftStation}
                    hideSearchWhenAllLoaded
                  />
                </div>
                {stationProfileError && <p role="status" className="muted">{stationProfileError}</p>}
                {sid && !sourceStation && !stationProfileError && canSource && <p role="status" className="muted">正在读取场站资料…</p>}
                <ApplicationFacts rows={[
                  ["场站名称", sourceStation?.name ?? ""],
                  ["场站地址", sourceStation?.address ?? ""],
                  ["运营商名称", sourceStation?.operator_name ?? ""],
                  ["场站种类", sourceStation ? stationTypes[sourceStation.station_type] ?? sourceStation.station_type : ""],
                  ["场站类型", sourceLabel(sourceStation?.usage_type)],
                  ["建设场所", sourceLabel(sourceStation?.construction_site)],
                  ["车位数量", facilities?.parking_spaces == null ? "" : String(facilities.parking_spaces)],
                ]} />
                {kind === "change" && (
                  <label className="application-form-control">
                    拟变更地址
                    <input
                      maxLength={255}
                      value={draftFields.address}
                      disabled={busy}
                      onChange={(event) => setDraftFields({ ...draftFields, address: event.target.value })}
                    />
                  </label>
                )}
              </section>
              <section className="application-form-section">
                <h3>联系信息</h3>
                <div className="application-form-fields">
                  <label>
                    联系人
                    <input
                      value={draftFields.contactName}
                      maxLength={100}
                      disabled={busy}
                      onChange={(event) => setDraftFields({ ...draftFields, contactName: event.target.value })}
                    />
                  </label>
                  <label>
                    联系方式
                    <input
                      type="tel"
                      value={draftFields.contactPhone}
                      maxLength={80}
                      disabled={busy}
                      onChange={(event) => setDraftFields({ ...draftFields, contactPhone: event.target.value })}
                    />
                  </label>
                  <label className="application-form-wide">
                    申请说明（选填）
                    <textarea
                      value={draftFields.note}
                      maxLength={2000}
                      rows={2}
                      disabled={busy}
                      onChange={(event) => setDraftFields({ ...draftFields, note: event.target.value })}
                    />
                  </label>
                </div>
              </section>
              <section className="application-form-section">
                <h3>供电信息</h3>
                <ApplicationFacts rows={[
                  ["是否独立报装", facilities?.independent_connection == null ? "" : facilities.independent_connection ? "是" : "否"],
                  ["报装电源容量", facilities?.supply_capacity == null ? "" : `${facilities.supply_capacity} ${facilities.supply_capacity_unit === "unknown" ? "（单位未提供）" : facilities.supply_capacity_unit}`],
                  ["站点额定总功率", sourceStation ? `${sourceStation.power_kw} kW` : ""],
                  ["供电类型", sourceLabel(facilities?.supply_type)],
                  ["电费类型", sourceLabel(facilities?.electricity_tariff)],
                ]} />
              </section>
              <section className="application-form-section">
                <h3>申请材料</h3>
                <p className="muted">暂存草稿后可分类上传材料，核对后提交审核。</p>
                {canMaterials && (
                  <div>
                    <button
                      type="button"
                      className="outline"
                      disabled={busy || !sid}
                      onClick={() => void create(true)}
                    >
                      暂存并上传材料
                    </button>
                  </div>
                )}
              </section>
              {error && <p className="error" role="alert">{error}</p>}
            </form>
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

          {operatorIntake ? (
            <h2 className="sr-only">我的场站申请</h2>
          ) : (
            <div className="panel-title">
              <div>
                <h2>场站申请审核</h2>
              </div>
              {stationWorkflow && (
                <button
                  type="button"
                  className="outline"
                  onClick={() => {
                    if (applicationView === "queue") {
                      onBackToAccess();
                      return;
                    }
                    setFocusedStationName("");
                    setDraft(initialViewQuery);
                    setQuery({ ...initialViewQuery });
                    setQueueOpen(false);
                  }}
                >
                  返回场站列表
                </button>
              )}
              {canExport && !listLoading && !error && (
                <a className="outline" href={applicationExportUrl(query)}>
                  导出申请清单
                </a>
              )}
            </div>
          )}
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
          <form className="query-bar" aria-label="场站申请查询条件" onSubmit={search}>
            <div className="query-fields">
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
            </div>
            <div className="query-actions">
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
            </div>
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
              {onOpenInterface && (
                <button type="button" className="outline" onClick={onOpenInterface}>
                  接口配置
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
                        {canSubmit && ["draft", "rejected"].includes(a.status) && (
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
                            onClick={(event) => onOpenStation(a.station_id, event.currentTarget)}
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
          <div className="action-row application-pagination" role="navigation" aria-label="申请分页">
            {!listLoading && !error && (
              <span className="pager-total" role="status">共 {total} 条</span>
            )}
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
            className="record-detail operator-application-detail"
            role="region"
            aria-label="申请详情工作区"
          >
            {error && !hasDetailActions && (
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
            <div className="panel-title application-detail-heading">
              <div className="application-detail-identity">
                <h2>APP-{detail.id} · {kinds[detail.kind]}</h2>
                <em className={detail.status === "approved" ? "green" : detail.status === "rejected" ? "red" : detail.status === "withdrawn" ? "muted" : "amber"}>
                  {operatorStatuses[detail.status]}
                </em>
                <span className="muted">记录版本 {detail.version}</span>
              </div>
              <button
                className="outline"
                disabled={busy || materialBusy || editorBusy}
                onClick={requestClose}
              >
                ← 返回申请列表
              </button>
            </div>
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
            <div className="application-review-layout">
              {progressOnly && (
                <section className="application-review-card application-review-progress">
                  <h3>当前操作</h3>
                  <button className="outline" onClick={() => setApplicationView("all")}>
                    前往接入申请办理
                  </button>
                </section>
              )}
              <div className="application-review-content">
                <section className="application-review-card">
                  <h3 id="application-evidence-heading" tabIndex={-1}>场站与送审资料</h3>
                  <ApplicationEvidencePanel
                    key={`evidence-${detail.id}`}
                    applicationId={detail.id}
                    version={detail.version}
                    status={detail.status}
                    revision={materialRevision}
                    onReview={setReview}
                  />
                </section>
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
                <section className="application-review-card application-note">
                  <h3>本次申请说明</h3>
                  <p>{applicationNote}</p>
                  {(proposedName || proposedAddress) && (
                    <dl className="application-form-facts">
                      {proposedName && (
                        <div>
                          <dt>拟变更名称</dt>
                          <dd>{proposedName}</dd>
                        </div>
                      )}
                      {proposedAddress && (
                        <div>
                          <dt>拟变更地址</dt>
                          <dd>{proposedAddress}</dd>
                        </div>
                      )}
                    </dl>
                  )}
                </section>
              </div>
              <section className="application-review-card application-review-history">
                <h3>处理记录</h3>
                {history.length ? (
                  <ol>
                    {history.map((h, i) => (
                      <li key={i}>
                        <strong>{actions[h.action] || h.action}</strong>
                        <time dateTime={h.created_at}>{submissionLabel(h.created_at)}</time>
                        {h.comment && <p>{h.comment}</p>}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="muted">暂无处理记录</p>
                )}
              </section>
            </div>
            {hasDetailActions && (
              <section
                className="application-review-card application-review-actions"
                aria-labelledby="application-actions-heading"
              >
                <h3 id="application-actions-heading" tabIndex={-1}>当前操作</h3>
                <label className="application-review-comment">
                  处理意见（选填）
                  <textarea
                    aria-label="处理意见"
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    rows={2}
                    maxLength={2000}
                    placeholder={canSubmitDetail ? "填写本次办理说明" : "填写撤回原因"}
                  />
                </label>
                <div className="action-row">
                  {canSubmitDetail && (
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
                      className="primary"
                      onClick={() => act("submit")}
                    >
                      提交审核
                    </button>
                  )}
                  {canWithdrawDetail && (
                    <button
                      disabled={busy || materialBusy || editorBusy}
                      className="outline"
                      onClick={() => act("withdraw")}
                    >
                      撤回申请
                    </button>
                  )}
                </div>
                {canSubmitDetail && editorDirty && (
                  <p className="muted">
                    请先<a href="#application-edit-heading">保存申请信息</a>，再提交审核。
                  </p>
                )}
                {error && (
                  <p className="error" role="alert">
                    {error}
                    {canSubmitDetail && error.startsWith("来源资料、申请或材料已更新") && (
                      <>。<a href="#application-evidence-heading">查看送审资料</a></>
                    )}
                    {canSubmitDetail && canEdit && error.startsWith("备案变更不支持修改场站名称") && (
                      <>。<a href="#application-edit-heading">查看申请信息</a></>
                    )}
                  </p>
                )}
              </section>
            )}
          </div>
        )}
      </section>
    </section>
  );
}
