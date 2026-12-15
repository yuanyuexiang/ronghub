"use client";
import { AcceptanceReviewDialog } from "./access-review";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability } from "./permissions";
import { usePageRefresh } from "./page-refresh";
import { ConfirmDialog, Pager, QueryBar, RowLink, Stars, TableToolbar } from "./list-kit";
import { businessStates, stationTypes } from "./station-map-types";
import { StationSyncAction, useCanSyncStations } from "./station-sync-action";

const initial = {
  q: "",
  district: "",
  operator_id: "",
  station_type: "",
  status: "",
  access_state: "",
  stars: "",
  site_state: "",
  source_sync_state: "",
};
type Filters = typeof initial;
type Row = ApiSchemas["MapStation"];
const siteStates: Record<string, string> = {
  unknown: "未提供",
  constructing: "建设中",
  offline: "关闭下线",
  maintenance: "维护中",
  normal: "正常使用",
};
const connectedStates = [
  "access_approved",
  "accepted",
  "operating",
  "decommissioned",
];
function accessStatus(row: Row) {
  if (connectedStates.includes(row.status)) return "已接入";
  if (row.latest_access_status === "submitted") return "待审核";
  if (row.latest_access_status === "rejected") return "已驳回";
  return "待接入";
}
const syncStates: Record<string, string> = {
  unknown: "未提供",
  active: "正常同步",
  removed: "来源已下架",
};
function parameters(value: Filters) {
  const { access_state, stars, ...filters } = value;
  return {
    ...filters,
    access_state:
      access_state === "connected" ? ("connected" as const) : undefined,
    operation_state:
      access_state === "pending_review" || access_state === "rejected"
        ? access_state
        : undefined,
    stars: stars ? Number(stars) : undefined,
    operator_id: value.operator_id ? Number(value.operator_id) : undefined,
    location: "all",
  };
}
const clock = (value: string | null) =>
  value
    ? new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "来源未提供";

export function StationDirectory({
  onOpen,
  actionMode,
  multidimensional = false,
  onApplication,
  actions,
  csrf,
}: {
  csrf?: string;
  onOpen: (id: number, opener: HTMLButtonElement) => void;
  multidimensional?: boolean;
  actionMode?: "access" | "operation" | "operator" | "ledger";
  onApplication?: (id: number, name: string, kind: string) => void;
  actions?: ReactNode;
}) {
  const accessMode = actionMode === "access";
  const [draft, setDraft] = useState(initial),
    [applied, setApplied] = useState(initial),
    [page, setPage] = useState(1),
    [pageSize, setPageSize] = useState(10);
  const [pendingReviews, setPendingReviews] = useState<Record<number, string[]>>({});
  const [confirming, setConfirming] = useState<{ row: Row; kind: string } | null>(null);
  // Prototype Vs68hP1nx: 竣工验收 reviews in a dialog over the station list.
  const [accepting, setAccepting] = useState<Row | null>(null);
  const [acting, setActing] = useState(false);
  const [districts, setDistricts] = useState<string[]>([]);
  const [rows, setRows] = useState<Row[]>([]),
    [total, setTotal] = useState(0),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [operators, setOperators] = useState<ApiSchemas["OperatorItem"][]>([]);
  const [optionsError, setOptionsError] = useState("");
  const [exporting, setExporting] = useState(false),
    [exportError, setExportError] = useState("");
  const canExport = useCapability("stations.export");
  const canSync = useCanSyncStations() && actionMode === "operator" && !!csrf;
  const [completedSyncId, setCompletedSyncId] = useState<number>();
  const canCreateApplication = useCapability("applications.create");
  const canReadApplications = useCapability("applications.read");
  const canReviewApplications = useCapability("applications.review");
  const includeApplicationState = Boolean(actionMode) && canReadApplications;
  const [activeApplications, setActiveApplications] = useState<
    NonNullable<ApiSchemas["MapStationPage"]["active_applications"]>
  >({});
  const canCreateRating = useCapability("ratings.create");
  const canReadRatings = useCapability("ratings.read");
  const revision = usePageRefresh();
  const request = useRef(0);
  const exportController = useRef<AbortController | null>(null);
  useEffect(() => () => exportController.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    setOptionsError("");
    if (!accessMode) {
      typedApi
        .GET("/api/v1/operators", {
          signal: controller.signal,
          cache: "no-store",
        })
        .then(({ data, error }) => {
          if (!controller.signal.aborted) {
            if (data) setOperators(data.items);
            else setOptionsError(apiError(error, "运营商选项读取失败"));
          }
        })
        .catch((e) => {
          if (!controller.signal.aborted) setOptionsError(e.message);
        });
    }
    typedApi
        .GET("/api/v1/map/options", {
          signal: controller.signal,
          cache: "no-store",
        })
        .then(({ data, error }) => {
          if (!controller.signal.aborted) {
            if (data) setDistricts(data.districts);
            else setOptionsError(apiError(error, "归属地区读取失败"));
          }
        })
        .catch((e) => {
          if (!controller.signal.aborted) setOptionsError(e.message);
        });
    return () => controller.abort();
  }, [accessMode, revision, completedSyncId]);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const sequence = ++request.current;
      setLoading(true);
      setRows([]);
      setError("");
      setExportError("");
      try {
        const { data, error } = await typedApi.GET("/api/v1/map/stations", {
          signal,
          cache: "no-store",
          params: {
            query: {
              ...parameters(applied),
              page,
              page_size: pageSize,
              include_application_state: includeApplicationState || undefined,
            },
          },
        });
        if (signal.aborted || sequence !== request.current) return;
        if (!data) throw new Error(apiError(error, "场站列表读取失败"));
        const last = Math.max(1, Math.ceil(data.total / pageSize));
        if (page > last) {
          setPage(last);
          return;
        }
        setRows(data.items);
        setActiveApplications(data.active_applications ?? {});
        setPendingReviews(data.pending_reviews ?? {});
        setTotal(data.total);
      } catch (e) {
        if (!signal.aborted && sequence === request.current) {
          setError(e instanceof Error ? e.message : "场站读取失败");
          setRows([]);
        }
      } finally {
        if (!signal.aborted && sequence === request.current) setLoading(false);
      }
    },
    [applied, page, pageSize, includeApplicationState],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, revision, completedSyncId]);
  async function exportRows() {
    exportController.current?.abort();
    const controller = new AbortController();
    exportController.current = controller;
    setExporting(true);
    setExportError("");
    try {
      const { data, error } = await typedApi.GET("/api/v1/map/export", {
        signal: controller.signal,
        cache: "no-store",
        parseAs: "blob",
        params: { query: parameters(applied) },
      });
      if (controller.signal.aborted) return;
      if (!data) throw new Error(apiError(error, "场站导出失败"));
      const url = URL.createObjectURL(data),
        link = document.createElement("a");
      link.href = url;
      link.download = "ronghub-stations.csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      if (!controller.signal.aborted)
        setExportError(e instanceof Error ? e.message : "导出失败");
    } finally {
      if (!controller.signal.aborted) setExporting(false);
    }
  }
  // Prototype 8otSNi9va / Vs68hP1nx / Oj8LDCEPD: approve a pending 投运 or 核销 straight
  // from the row after 提示 · 是否确认; other reviews open the application itself.
  async function confirmOperation() {
    if (!confirming || !csrf) return;
    const { row, kind } = confirming;
    setActing(true);
    setError("");
    try {
      const { data: list, error: listError } = await typedApi.GET(
        "/api/v1/applications",
        {
          cache: "no-store",
          params: {
            query: { station_id: row.id, kind, status: "submitted", page_size: 1 },
          },
        },
      );
      const target = list?.items[0];
      if (!target) throw new Error(apiError(listError, "该场站没有待审核的申请"));
      const { data, error } = await typedApi.POST(
        "/api/v1/applications/{application_id}/actions",
        {
          headers: { "x-csrf-token": csrf },
          params: { path: { application_id: target.id } },
          body: { action: "approve", version: target.version, comment: "" },
        },
      );
      if (!data) throw new Error(apiError(error, "办理失败"));
      setConfirming(null);
      const controller = new AbortController();
      await load(controller.signal);
    } catch (e) {
      setError(e instanceof Error ? e.message : "办理失败");
      setConfirming(null);
    } finally {
      setActing(false);
    }
  }
  const select = (
    key: keyof Filters,
    label: string,
    options: Record<string, string>,
    aria = `${label}筛选`,
    placeholder = "全部",
  ) => (
    <label key={key}>
      {label}
      <select
        aria-label={aria}
        value={draft[key]}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
      >
        <option value="">{placeholder}</option>
        {Object.entries(options).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
  const staff = actionMode === "access" || actionMode === "operation" || actionMode === "ledger";
  function rowActions(row: Row) {
    const pending = pendingReviews[row.id] ?? [];
    const waiting = (kind: string) => pending.includes(kind);
    const operationKind = row.status === "operating" ? "decommission" : "commission";
    const operationButton = (
      <RowLink
        key="operation"
        danger={operationKind === "decommission"}
        disabled={!waiting(operationKind)}
        title={waiting(operationKind) ? undefined : "该场站没有待审核的申请"}
        onClick={() =>
          csrf && actionMode === "operation"
            ? setConfirming({ row, kind: operationKind })
            : onApplication?.(row.id, row.name, operationKind)
        }
      >
        {operationKind === "decommission" ? "核销" : "投运"}
      </RowLink>
    );
    const detail = (
      <RowLink key="detail" label={`查看详情 ${row.name}`} onClick={(event) => onOpen(row.id, event.currentTarget)}>
        详情
      </RowLink>
    );
    if (actionMode === "operation") return [operationButton];
    if (staff && onApplication)
      return [
        detail,
        <RowLink
          key="access"
          disabled={!waiting("access")}
          title={waiting("access") ? undefined : "该场站没有待审核的接入申请"}
          onClick={() => onApplication(row.id, row.name, "access")}
        >
          接入审核
        </RowLink>,
        operationButton,
        ...(accessMode && canReviewApplications && waiting("acceptance")
          ? [
              <RowLink
                key="acceptance"
                onClick={() =>
                  csrf ? setAccepting(row) : onApplication(row.id, row.name, "acceptance")
                }
              >
                竣工验收
              </RowLink>,
            ]
          : []),
      ];
    if (actionMode !== "operator" || !onApplication) return [detail];
    const active = activeApplications[row.id];
    const accessed = ["access_approved", "accepted", "operating"].includes(row.status);
    // Prototype note: 接入变更 is greyed while an access application is under review.
    const changeBlocked =
      active && (active.status === "submitted" || active.kind !== "change");
    const out = [detail];
    if (canCreateApplication && canReadApplications && (row.status === "pending" || accessed))
      out.push(
        <RowLink
          key="apply"
          disabled={row.status !== "pending" && Boolean(changeBlocked)}
          title={changeBlocked ? "该场站已有办理中的申请" : undefined}
          onClick={() =>
            onApplication(row.id, row.name, row.status === "pending" ? "access" : "change")
          }
        >
          {row.status === "pending" ? "接入申请" : "接入变更"}
        </RowLink>,
      );
    if (canCreateRating && canReadRatings && accessed)
      out.push(
        <RowLink key="rating" onClick={() => onApplication(row.id, row.name, "rating")}>
          星级申报
        </RowLink>,
      );
    return out;
  }
  const reset = () => {
    setDraft(initial);
    setApplied({ ...initial });
    setPage(1);
  };
  return (
    <section
      className="panel station-directory record-list"
      aria-label="场站信息查询"
    >
      <QueryBar
        busy={loading}
        resetLabel="重置场站筛选"
        collapseLabel={accessMode ? "隐藏" : undefined}
        rememberFold={!accessMode}
        onSearch={() => {
          setPage(1);
          setApplied({ ...draft });
        }}
        onReset={reset}
        more={!accessMode && (
          <>
            <label>
              运营商
              <select
                aria-label="场站运营商筛选"
                value={draft.operator_id}
                onChange={(e) => setDraft({ ...draft, operator_id: e.target.value })}
              >
                <option value="">全部授权运营商</option>
                {operators.map((operator) => (
                  <option key={operator.id} value={operator.id}>
                    {operator.name}
                  </option>
                ))}
              </select>
            </label>
            {select("station_type", "场站种类", stationTypes)}
            {!multidimensional &&
              select("status", "流转状态", businessStates, "场站状态筛选")}
            {multidimensional && (
              <label>
                接入状态
                <select
                  aria-label="接入状态筛选"
                  value={draft.access_state}
                  onChange={(e) => setDraft({ ...draft, access_state: e.target.value })}
                >
                  <option value="">全部</option>
                  <option value="pending_review" disabled={!canReadApplications}>
                    待审核
                  </option>
                  <option value="rejected" disabled={!canReadApplications}>
                    已驳回
                  </option>
                  <option value="connected">已接入</option>
                </select>
              </label>
            )}
            {multidimensional && canReadRatings && (
              <label>
                星级评级
                <select
                  aria-label="星级评级筛选"
                  value={draft.stars}
                  onChange={(e) => setDraft({ ...draft, stars: e.target.value })}
                >
                  <option value="">全部</option>
                  {[1, 2, 3, 4, 5].map((stars) => (
                    <option key={stars} value={stars}>
                      {stars}星
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
      >
        <label>
          {accessMode ? "电站名称" : "场站名称"}
          <input
            aria-label="搜索场站"
            placeholder={accessMode ? "请输入电站名称" : "请输入场站名称"}
            maxLength={150}
            value={draft.q}
            onChange={(e) => setDraft({ ...draft, q: e.target.value })}
          />
        </label>
        <label>
          区域
          <select
            aria-label="场站区域筛选"
            value={draft.district}
            onChange={(e) => setDraft({ ...draft, district: e.target.value })}
          >
            <option value="">{accessMode ? "请选择站点区域" : "全部授权区域"}</option>
            {districts.map((district) => (
              <option key={district}>{district}</option>
            ))}
          </select>
        </label>
        {select("site_state", "站点状态", siteStates, "站点运营状态筛选", accessMode ? "请选择站点状态" : undefined)}
        {select("source_sync_state", "场站同步状态", syncStates, undefined, accessMode ? "请选择场站同步状态" : undefined)}
      </QueryBar>
      {(canExport || canSync || actions) && (
        <TableToolbar>
          {canExport && (
            <button
              className="outline"
              aria-label="导出场站CSV"
              disabled={loading || exporting}
              onClick={exportRows}
            >
              {exporting ? "正在导出…" : "导出"}
            </button>
          )}
          {canSync && (
            <StationSyncAction
              csrf={csrf}
              disabled={loading}
              onCompleted={setCompletedSyncId}
            />
          )}
          {actions}
        </TableToolbar>
      )}
      {optionsError && (
        <p role="alert" className="error application-list-note">
          {optionsError}
        </p>
      )}
      {error && (
        <p role="alert" className="error application-list-note">
          {error}
        </p>
      )}
      {exportError && (
        <p role="alert" className="error application-list-note">
          {exportError}
        </p>
      )}
      <div
        className="table-wrap"
        aria-busy={loading}
        role="region"
        aria-label="场站记录"
        tabIndex={0}
      >
        <table className="fit-table">
          <thead>
            <tr>
              {[
                "场站名称",
                "运营商",
                "区域",
                "详细地址",
                "场站种类",
                "接入状态",
                "首次接入时间",
                "投运核销",
                actionMode === "operator" ? "当前星级" : "星级评级",
                "操作",
              ].map((label) => (
                <th key={label} className={label === "操作" ? "nowrap" : undefined}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td className="mid">
                  <b>{row.name}</b>
                </td>
                <td className="mid">{row.operator_name}</td>
                <td className="nowrap">{row.district || "—"}</td>
                <td className="wide">{row.address || "—"}</td>
                <td className="nowrap">{stationTypes[row.station_type] || "—"}</td>
                <td className="nowrap">
                  <em
                    className={
                      accessStatus(row) === "已接入"
                        ? "green"
                        : accessStatus(row) === "已驳回"
                          ? "red"
                          : "amber"
                    }
                  >
                    {multidimensional || staff
                      ? accessStatus(row)
                      : businessStates[row.status] || row.status}
                  </em>
                </td>
                <td className="nowrap cell-meta">
                  {row.source_first_connected_at
                    ? clock(row.source_first_connected_at)
                    : "—"}
                </td>
                <td className="nowrap">
                  {row.status === "operating"
                    ? (accessMode ? "正常" : "已投运")
                    : row.status === "decommissioned"
                      ? "已核销"
                      : "—"}
                </td>
                <td className="nowrap">
                  <Stars value={row.effective_stars} />
                </td>
                <td className="nowrap">
                  <div className="row-links">{rowActions(row)}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {loading && (
        <p className="empty" role="status">
          正在加载场站…
        </p>
      )}
      {!loading && !error && !rows.length && (
        <p className="empty">当前条件下没有场站数据</p>
      )}
      <Pager
        page={page}
        pageSize={pageSize}
        total={total}
        busy={loading}
        onPage={setPage}
        onPageSize={(size) => {
          setPageSize(size);
          setPage(1);
        }}
        prevLabel="场站上一页"
        nextLabel="场站下一页"
        showTotal={!loading && !error}
      />
      {accepting && csrf && (
        <AcceptanceReviewDialog
          stationId={accepting.id}
          stationName={accepting.name}
          csrf={csrf}
          onClose={() => setAccepting(null)}
          onDone={() => {
            setAccepting(null);
            void load(new AbortController().signal);
          }}
        />
      )}
      {confirming && (
        <ConfirmDialog
          busy={acting}
          message={
            confirming.kind === "decommission"
              ? `是否确认核销「${confirming.row.name}」？核销后场站不再提供服务。`
              : `电站启用后，该电站正常提供服务，是否确认【启用】「${confirming.row.name}」？`
          }
          onCancel={() => setConfirming(null)}
          onConfirm={() => void confirmOperation()}
        />
      )}
    </section>
  );
}
