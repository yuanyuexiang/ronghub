"use client";
import {
  MapStationStars,
  SupervisionMapDetail,
  SupervisionMapOverview,
} from "./supervision-map-overview";
import "./supervision-map.css";
import { StationObservations } from "./station-observations";
import { DeviceInventory } from "./device-inventory";
import { usePageRefresh } from "./page-refresh";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { apiFetch } from "../lib/api-fetch";
import type { paths } from "@ronghub/api-schema";
import { useCapability } from "./permissions";
import {
  businessStates,
  locationReasons,
  MapPoint,
  MapQueryResponse,
  runtimeStates,
  StationPoint,
  stationTypes,
  Viewport,
} from "./station-map-types";
const MapCanvas = dynamic(() => import("./station-map-canvas"), {
  ssr: false,
  loading: () => <p className="empty">正在加载地图组件…</p>,
});
import { hasBasemap, basemapName } from "./station-map-config";
import { MultiSelect, Pager } from "./list-kit";
const empty = {
  q: "",
  district: "",
  operator_id: "",
  station_type: "",
  status: "",
  runtime_state: "",
  operation_state: "",
  min_power: "",
  max_power: "",
  stars: "",
  usage_type: "",
  construction_site: "",
  site_state: "",
  source_sync_state: "",
};
type MapResponse = MapQueryResponse;
type ExportQuery = NonNullable<
  paths["/api/v1/map/export"]["get"]["parameters"]["query"]
>;
async function read<T>(
  request: Promise<{ data?: T; error?: unknown }>,
): Promise<T> {
  const result = await request;
  if (!result.data) throw new Error(apiError(result.error, "地图数据读取失败"));
  return result.data;
}
export function StationMapPanel({
  compact = false,
  supervisionOverview = false,
  onStationOpen,
  onViewRating,
  onViewLedger,
}: {
  compact?: boolean;
  supervisionOverview?: boolean;
  // When set, a chosen station is handed to the caller instead of the inline summary.
  onStationOpen?: (stationId: number) => void;
  onViewRating?: (point: StationPoint) => void;
  onViewLedger?: (point: StationPoint) => void;
} = {}) {
  const FilterContainer = compact ? "details" : "section";
  const [classifications, setClassifications] = useState<
    Partial<ApiSchemas["MapClassifications"]>
  >({});
  const canReadApplications = useCapability("applications.read");
  const [districts, setDistricts] = useState<string[]>([]);
  const [operatorSearch, setOperatorSearch] = useState("");
  const [filtersVisible, setFiltersVisible] = useState(true);
  const [detail, setDetail] = useState<ApiSchemas["StationDetail"] | null>(
    null,
  );
  const canRating = useCapability("ratings.read");
  const canExport = useCapability("stations.export");
  const [exportQuery, setExportQuery] = useState<ExportQuery | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState("");
  const exportController = useRef<AbortController | null>(null);
  useEffect(() => () => exportController.current?.abort(), []);
  const [draft, setDraft] = useState(empty),
    [filters, setFilters] = useState(empty),
    [view, setView] = useState<Viewport | null>(null),
    [data, setData] = useState<MapResponse | null>(null),
    [rows, setRows] = useState<StationPoint[]>([]),
    [total, setTotal] = useState(0),
    [page, setPage] = useState(1),
    [location, setLocation] = useState("view"),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [refresh, setRefresh] = useState(0),
    [reset, setReset] = useState(0),
    [operators, setOperators] = useState<{ id: number; name: string }[]>([]),
    [selected, setSelected] = useState<StationPoint | null>(null),
    [detailLoading, setDetailLoading] = useState(false),
    [focus, setFocus] = useState<{
      latitude: number;
      longitude: number;
      nonce: number;
    } | null>(null),
    [tileError, setTileError] = useState(false);
  const summaryRef = useRef<HTMLElement>(null);
  const mapSectionRef = useRef<HTMLElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected && !supervisionOverview)
      summaryRef.current?.scrollIntoView({
        block: "start",
        behavior: "smooth",
      });
  }, [selected?.id, supervisionOverview]);
  const sequence = useRef(0),
    selectedSequence = useRef(0);
  const reportedViewport = useRef("");
  const onViewport = useCallback((next: Viewport) => {
    const bounds = JSON.stringify(next);
    if (bounds === reportedViewport.current) return;
    reportedViewport.current = bounds;
    setView(next);
    if (location === "view") setPage(1);
  }, [location]);
  const onTileError = useCallback(
    (failed: boolean) => setTileError(failed),
    [],
  );
  useEffect(() => {
    read(typedApi.GET("/api/v1/map/options", { cache: "no-store" }))
      .then((data) => {
        setClassifications(data.classifications);
        setDistricts(data.districts);
      })
      .catch((e) => setError(e.message));
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible")
        setRefresh((value) => value + 1);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const pageRefreshRevision = usePageRefresh();
  useEffect(() => {
    read(typedApi.GET("/api/v1/operators", { cache: "no-store" }))
      .then((d) => setOperators(d.items))
      .catch((e) => setError(e.message));
  }, [pageRefreshRevision]);
  useEffect(() => {
    if (!view) return;
    const controller = new AbortController(),
      id = ++sequence.current;
    setLoading(true);
    setError("");
    setExportError("");
    const query = {
      ...filters,
      ...view,
      operator_id: filters.operator_id
        ? Number(filters.operator_id)
        : undefined,
      stars: filters.stars ? Number(filters.stars) : undefined,
      min_power: filters.min_power || undefined,
      max_power: filters.max_power || undefined,
    };
    Promise.all([
      read<MapResponse>(
        typedApi.GET("/api/v1/map", {
          params: {
            query: {
              ...query,
              include_overview: supervisionOverview || undefined,
            },
          },
          cache: "no-store",
          signal: controller.signal,
        }),
      ),
      read(
        typedApi.GET("/api/v1/map/stations", {
          params: { query: { ...query, location, page } },
          cache: "no-store",
          signal: controller.signal,
        }),
      ),
    ])
      .then(([map, list]) => {
        if (id === sequence.current) {
          setData(map);
          setRows(list.items);
          setSelected((current) => {
            if (!current) return current;
            const updated = list.items.find((point) => point.id === current.id);
            return updated ? { ...current, effective_stars: updated.effective_stars } : current;
          });
          setTotal(list.total);
          setExportQuery({ ...query, location });
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted && id === sequence.current) {
          setError(e.message);
          setData(null);
          setRows([]);
          setTotal(0);
          setExportQuery(null);
        }
      })
      .finally(() => {
        if (id === sequence.current) setLoading(false);
      });
    return () => controller.abort();
  }, [
    filters,
    view,
    page,
    location,
    refresh,
    pageRefreshRevision,
    supervisionOverview,
  ]);
  async function exportList() {
    if (!exportQuery || loading || exportController.current) return;
    const controller = new AbortController();
    exportController.current = controller;
    setExportBusy(true);
    setExportError("");
    try {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(exportQuery)) {
        if (value !== undefined && value !== null && value !== "")
          params.set(key, String(value));
      }
      const response = await apiFetch("/api/v1/map/export?" + params, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok)
        throw new Error(
          apiError(await response.json(), "场站导出失败，请重试"),
        );
      if (!response.headers.get("content-type")?.startsWith("text/csv"))
        throw new Error("未收到CSV文件，请重试");
      const file = await response.blob();
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = "ronghub-map-stations.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      if (!controller.signal.aborted)
        setExportError(
          reason instanceof Error ? reason.message : "场站导出失败，请重试",
        );
    } finally {
      if (exportController.current === controller) {
        exportController.current = null;
        setExportBusy(false);
      }
    }
  }
  async function open(point: StationPoint) {
    if (onStationOpen) {
      if (!point.unplottable_reason)
        setFocus({
          latitude: Number(point.latitude),
          longitude: Number(point.longitude),
          nonce: Date.now(),
        });
      onStationOpen(point.id);
      return;
    }
    const id = ++selectedSequence.current;
    setSelected(point);
    setDetail(null);
    setDetailLoading(true);
    setError("");
    if (!point.unplottable_reason)
      setFocus({
        latitude: Number(point.latitude),
        longitude: Number(point.longitude),
        nonce: Date.now(),
      });
    try {
      const station = await read(
        typedApi.GET("/api/v1/stations/{station_id}", {
          params: {
            path: { station_id: point.id },
            query: {
              include_connector_snapshot: supervisionOverview || undefined,
            },
          },
          cache: "no-store",
        }),
      );
      if (id === selectedSequence.current) {
        setSelected({ ...point, ...station });
        if (supervisionOverview) setDetail(station);
      }
    } catch (e) {
      if (id === selectedSequence.current)
        setError(e instanceof Error ? e.message : "场站详情读取失败");
    } finally {
      if (id === selectedSequence.current) setDetailLoading(false);
    }
  }
  function searchMap() {
    if (operatorSearch && !draft.operator_id) return;
    selectedSequence.current++;
    setSelected(null);
    setPage(1);
    setFilters({ ...draft });
  }
  function resetFilters() {
    setDraft(empty);
    setFilters(empty);
    setOperatorSearch("");
    setPage(1);
    selectedSequence.current++;
    setSelected(null);
  }
  function updateFilter(key: keyof typeof empty, value: string) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }

  // Workbench card (prototype a5f7lKByn): one compact row instead of the full filter panel.
  const quickFilter = compact && (
    <form
      className="map-quick-filter"
      aria-label="地图快速筛选"
      onSubmit={(e) => {
        e.preventDefault();
        searchMap();
      }}
    >
      <input
        aria-label="地图场站名称"
        placeholder="场站名称"
        value={draft.q}
        maxLength={150}
        onChange={(e) => setDraft({ ...draft, q: e.target.value })}
      />
      <input
        aria-label="地图区域"
        placeholder="区域"
        value={draft.district}
        maxLength={50}
        onChange={(e) => setDraft({ ...draft, district: e.target.value })}
      />
      <select
        aria-label="地图来源同步状态"
        value={draft.source_sync_state}
        onChange={(e) => setDraft({ ...draft, source_sync_state: e.target.value })}
      >
        <option value="">同步状态</option>
        {Object.entries(classifications.source_sync_state ?? {}).map(([value, title]) => (
          <option key={value} value={value}>
            {title}
          </option>
        ))}
      </select>
      <button className="primary" type="submit" disabled={loading}>
        筛选地图
      </button>
    </form>
  );
  const associationFilters = supervisionOverview && (
    <section
      className="panel supervision-map-filter-panel"
      aria-label="地图查询条件"
    >
      <form
        className="business-form supervision-map-filters"
        onSubmit={(e) => {
          e.preventDefault();
          searchMap();
        }}
      >
        <div className="supervision-map-filter-fields" hidden={!filtersVisible}>
          <label>
            归属地区
            <select
              value={draft.district}
              onChange={(e) => updateFilter("district", e.target.value)}
            >
              <option value="">福州市 · 全部授权地区</option>
              <optgroup label="福州市">
                {districts.map((district) => (
                  <option key={district}>{district}</option>
                ))}
              </optgroup>
            </select>
          </label>
          <label>
            归属运营商
            <input
              list="supervision-map-operators"
              value={operatorSearch}
              placeholder="搜索运营商名称"
              autoComplete="off"
              maxLength={150}
              onChange={(e) => {
                const value = e.target.value;
                setOperatorSearch(value);
                const operator = operators.find((row) => row.name === value);
                updateFilter(
                  "operator_id",
                  operator ? String(operator.id) : "",
                );
              }}
            />
            <datalist id="supervision-map-operators">
              {operators.map((operator) => (
                <option key={operator.id} value={operator.name} />
              ))}
            </datalist>
          </label>
          {(
            [
              ["usage_type", "站点类型"],
              ["construction_site", "建设场所"],
            ] as const
          ).map(([key, label]) => (
            <MultiSelect
              key={key}
              label={label}
              options={Object.entries(classifications[key] ?? {})}
              value={draft[key]}
              onChange={(next) => updateFilter(key, next)}
            />
          ))}
          <MultiSelect
            label="运营状态"
            options={[
              ["operating", "运营中"],
              ["constructing", "建设中"],
              ["pending_review", "待审核"],
              ["rejected", "审核驳回"],
            ]}
            disabledValues={canReadApplications ? [] : ["pending_review", "rejected"]}
            value={draft.operation_state}
            onChange={(next) => updateFilter("operation_state", next)}
          />
          <fieldset className="supervision-map-power">
            <legend>场站功率（kW）</legend>
            <input
              type="number"
              min={0}
              max={9999999999}
              step="0.01"
              aria-label="最小场站功率"
              value={draft.min_power}
              onChange={(e) => updateFilter("min_power", e.target.value)}
            />
            <span>至</span>
            <input
              type="number"
              min={0}
              max={9999999999}
              step="0.01"
              aria-label="最大场站功率"
              value={draft.max_power}
              onChange={(e) => updateFilter("max_power", e.target.value)}
            />
          </fieldset>
          <label>
            场站名称
            <input
              aria-label="地图场站名称"
              value={draft.q}
              maxLength={150}
              onChange={(e) => updateFilter("q", e.target.value)}
            />
          </label>
        </div>
        <div className="supervision-map-actions">
          <button
            className="outline"
            type="button"
            aria-expanded={filtersVisible}
            onClick={() => setFiltersVisible((visible) => !visible)}
          >
            {filtersVisible ? "收起筛选" : "展开筛选"}
          </button>
          <button
            className="primary"
            disabled={loading || Boolean(operatorSearch && !draft.operator_id)}
          >
            查询
          </button>
          <button className="outline" type="button" onClick={resetFilters}>
            重置
          </button>
          {operatorSearch && !draft.operator_id && (
            <small role="status">请从列表选择归属运营商</small>
          )}
          {loading && <small role="status">正在更新…</small>}
        </div>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );

  const filterPanel = (
    <FilterContainer
      className={compact ? "map-filter-panel" : "panel map-filter-panel"}
    >
      {compact && <summary>筛选地图与场站</summary>}
      {!compact && (
        <div className="panel-title">
          <h2>场站筛选</h2>
        </div>
      )}
      <form
        className="business-form map-filter-form"
        onSubmit={(e) => {
          e.preventDefault();
          searchMap();
        }}
      >
        <label>
          场站名称
          <input
            aria-label="地图场站名称"
            value={draft.q}
            maxLength={150}
            onChange={(e) => setDraft({ ...draft, q: e.target.value })}
          />
        </label>
        <label>
          区域
          <input
            aria-label="地图区域"
            value={draft.district}
            maxLength={50}
            placeholder="授权范围全部"
            onChange={(e) => setDraft({ ...draft, district: e.target.value })}
          />
        </label>
        <label>
          运营商
          <select
            aria-label="地图运营商"
            value={draft.operator_id}
            onChange={(e) =>
              setDraft({ ...draft, operator_id: e.target.value })
            }
          >
            <option value="">全部授权企业</option>
            {operators.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        {(
          [
            ["station_type", "场站类型", stationTypes],
            ["status", "业务状态", businessStates],
            ["runtime_state", "运行快照", runtimeStates],
          ] as const
        ).map(([key, label, options]) => (
          <label key={key}>
            {label}
            <select
              aria-label={`地图${label}`}
              value={draft[key]}
              onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
            >
              <option value="">全部</option>
              {Object.entries(options).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        ))}
        <details className="map-advanced-filters">
          <summary>更多筛选（用途、场所、功率、星级）</summary>
          <div className="map-advanced-fields">
            {(
              [
                ["usage_type", "用途"],
                ["construction_site", "建设场所"],
                ["site_state", "站点运营状态"],
                ["source_sync_state", "来源同步状态"],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                {label}
                <select
                  aria-label={`地图${label}`}
                  value={draft[key]}
                  onChange={(e) =>
                    setDraft({ ...draft, [key]: e.target.value })
                  }
                >
                  <option value="">全部</option>
                  {Object.entries(classifications[key] ?? {}).map(
                    ([value, text]) => (
                      <option key={value} value={value}>
                        {text}
                      </option>
                    ),
                  )}
                </select>
              </label>
            ))}
            <label>
              最小功率kW
              <input
                aria-label="地图最小功率"
                type="number"
                min={0}
                step="0.01"
                value={draft.min_power}
                onChange={(e) =>
                  setDraft({ ...draft, min_power: e.target.value })
                }
              />
            </label>
            <label>
              最大功率kW
              <input
                aria-label="地图最大功率"
                type="number"
                min={0}
                step="0.01"
                value={draft.max_power}
                onChange={(e) =>
                  setDraft({ ...draft, max_power: e.target.value })
                }
              />
            </label>
            {canRating && (
              <label>
                有效星级
                <select
                  aria-label="地图有效星级"
                  value={draft.stars}
                  onChange={(e) =>
                    setDraft({ ...draft, stars: e.target.value })
                  }
                >
                  <option value="">不限</option>
                  {[0, 1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n}星
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </details>
        <div className="map-filter-actions">
          <button className="primary" disabled={loading}>
            筛选地图
          </button>
          <button className="outline" type="button" onClick={resetFilters}>
            重置筛选
          </button>
        </div>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </FilterContainer>
  );
  return (
    <div
      className={`business-stack map-page${supervisionOverview ? " supervision-map" : ""}`}
    >
      {supervisionOverview ? associationFilters : !compact && filterPanel}
      {supervisionOverview && (
        <SupervisionMapOverview
          overview={data?.overview}
          canReadApplications={canReadApplications}
        />
      )}
      <section className="panel map-canvas-panel" ref={mapSectionRef}>
        <div className="panel-title">
          <div>
            {/* The operator workbench titles this section itself. */}
            {!onStationOpen && <h2>场站分布地图</h2>}
            <p>
              {!hasBasemap
                ? "坐标视图，尚未配置客户底图；不含道路或行政边界"
                : tileError
                  ? "底图暂不可用，点位及查询仍可使用"
                  : basemapName}
            </p>
          </div>
          <div className="map-title-actions">
            {quickFilter}
            <button className="outline" onClick={() => setReset((r) => r + 1)}>
              回到福州视窗
            </button>
          </div>
        </div>
        {!supervisionOverview && !compact && (
          <div className="map-summary">
            {!compact && (
              <div className="map-counts" aria-label="地图查询概况">
                <span>
                  筛选场站 <b>{data?.matching ?? "—"}</b>
                </span>
                <span>
                  可定位 <b>{data?.mappable ?? "—"}</b>
                </span>
                <span>
                  当前视窗 <b>{data?.in_view ?? "—"}</b>
                </span>
              </div>
            )}
            <button
              className="outline"
              onClick={() => {
                setLocation("unlocated");
                setPage(1);
              }}
            >
              待定位 / 待适配 {data?.unplottable ?? "—"}
            </button>
            {loading && <small role="status">正在更新…</small>}
          </div>
        )}
        {data?.truncated && (
          <p className="demo">
            当前视窗聚合过多，请放大；分页列表仍提供完整查询结果。
          </p>
        )}
        <div className={compact ? "map-workspace compact" : "map-workspace"}>
          <div>
            <MapCanvas
              items={data?.items ?? []}
              selectedId={selected?.id ?? null}
              onSelect={open}
              onViewport={onViewport}
              focus={focus}
              reset={reset}
              onTileError={onTileError}
            />
            {!supervisionOverview && !compact && (
              <div className="map-legend">
                {Object.entries(runtimeStates).map(([k, v]) => (
                  <span key={k}>
                    <i className={`map-dot state-${k}`} />
                    {v}
                  </span>
                ))}
                <small>聚合数字表示站点数；同坐标点可用列表选择。</small>
              </div>
            )}
          </div>
          <MapListFrame compact={compact} total={total}>
            <div
              role="complementary"
              className="map-station-list"
              aria-label="地图场站列表"
            >
              <div className="map-station-scroll" ref={listScrollRef}>
                {supervisionOverview && selected ? (
                  <SupervisionMapDetail
                    point={selected}
                    details={detail}
                    loading={detailLoading}
                    canViewRating={canRating}
                    onViewRating={canRating && onViewRating ? () => onViewRating(selected) : undefined}
                    onViewLedger={onViewLedger ? () => onViewLedger(selected) : undefined}
                    onClose={() => {
                      selectedSequence.current++;
                      setSelected(null);
                    }}
                  />
                ) : (
                  <>
                    <label>
                      {supervisionOverview ? "场站列表" : "列表范围"}
                      <select
                        aria-label="地图列表范围"
                        value={location}
                        onChange={(e) => {
                          setLocation(e.target.value);
                          setPage(1);
                        }}
                      >
                        <option value="view">当前视窗</option>
                        <option value="all">全部筛选结果</option>
                        <option value="unlocated">待定位 / 待适配</option>
                      </select>
                    </label>
                    {canExport && !compact && (
                      <div className="map-export">
                        <button
                          className="outline"
                          disabled={loading || exportBusy || !exportQuery}
                          onClick={exportList}
                        >
                          {exportBusy ? "正在导出…" : "导出当前范围 CSV"}
                        </button>
                        <small>
                          按已查询条件及列表范围导出全部结果，最多10000条。
                        </small>
                        {exportError && (
                          <p className="error" role="alert">
                            {exportError}
                          </p>
                        )}
                      </div>
                    )}
                    {rows.map((point) => (
                      <button
                        className={`map-station-row ${selected?.id === point.id ? "selected" : ""}`}
                        key={point.id}
                        onClick={() => open(point)}
                        aria-label={`查看地图场站：${point.name}`}
                      >
                        <b>{point.name}</b>
                        {canRating && <MapStationStars stars={point.effective_stars} />}
                        <small>
                          {point.operator_name} · {point.district}
                        </small>
                        <span>
                          {businessStates[point.status]} ·{" "}
                          {runtimeStates[point.runtime_state]}
                        </span>
                        <small>
                          {point.unplottable_reason
                            ? locationReasons[point.unplottable_reason]
                            : point.location_is_demo
                              ? "演示坐标"
                              : "来源坐标"}{" "}
                          · {point.power_kw}kW
                        </small>
                      </button>
                    ))}
                    {!rows.length && !loading && (
                      <p className="empty">当前范围没有场站</p>
                    )}
                  </>
                )}
              </div>
              {!(supervisionOverview && selected) && (
                <Pager
                  compact
                  label="地图列表分页"
                  unit="站"
                  page={page}
                  pageSize={20}
                  total={total}
                  busy={loading}
                  prevLabel="地图列表上一页"
                  nextLabel="地图列表下一页"
                  onPage={(next) => {
                    setPage(next);
                    listScrollRef.current?.scrollTo({ top: 0 });
                  }}
                />
              )}
            </div>
          </MapListFrame>
        </div>
        <p className="map-data-note">
          运行状态来自最近同步快照，缺失或过期的枪口状态按未知处理。地图仅显示可用的 WGS84
          坐标。
          {data && (
            <>
              {" "}
              更新于{" "}
              {new Date(data.generated_at).toLocaleString("zh-CN", {
                timeZone: "Asia/Shanghai",
                hour12: false,
              })}
              （查询时间）
            </>
          )}
        </p>
      </section>
      {selected && !supervisionOverview && (
        <section className="panel" ref={summaryRef}>
          <div className="panel-title">
            <div>
              <h2>{selected.name} · 场站摘要</h2>
              <p>
                {selected.operator_name} · {selected.district}
              </p>
            </div>
            <button
              className="outline"
              onClick={() => {
                selectedSequence.current++;
                setSelected(null);
                mapSectionRef.current?.scrollIntoView({
                  block: "start",
                  behavior: "smooth",
                });
              }}
            >
              关闭地图摘要
            </button>
          </div>
          {detailLoading ? (
            <p className="empty">读取场站设备快照…</p>
          ) : (
            <div className="detail-grid">
              <div>
                <p>{selected.address}</p>
                <p>
                  {stationTypes[selected.station_type]} ·{" "}
                  {businessStates[selected.status]} · {selected.power_kw}kW
                </p>
                <p>
                  用途：
                  {classifications.usage_type?.[selected.usage_type] ??
                    "未提供"}{" "}
                  · 建设场所：
                  {classifications.construction_site?.[
                    selected.construction_site
                  ] ?? "未提供"}
                </p>
                <p>
                  站点运营：
                  {classifications.site_state?.[selected.site_state] ??
                    "未提供"}{" "}
                  · 同步：
                  {classifications.source_sync_state?.[
                    selected.source_sync_state
                  ] ?? "未提供"}
                </p>
                <p>
                  来源首次接入时间：
                  {selected.source_first_connected_at
                    ? new Date(
                        selected.source_first_connected_at,
                      ).toLocaleString("zh-CN")
                    : "未提供"}
                </p>
                <p>
                  运行快照：{runtimeStates[selected.runtime_state]}；已观察{" "}
                  {selected.observed_connectors} / 台账 {selected.connectors}{" "}
                  个接口
                </p>
                {canRating && (
                  <p>
                    有效星级：
                    {selected.effective_stars === null
                      ? "未评定或有效期未确认"
                      : `${selected.effective_stars}星`}
                  </p>
                )}
                <p>
                  坐标：{selected.longitude ?? "未提供"}，
                  {selected.latitude ?? "未提供"}（{selected.coordinate_system}
                  ）{selected.location_is_demo ? " · 演示坐标" : ""}
                </p>
                <p className="muted">
                  场站同步时间：
                  {new Date(selected.synced_at).toLocaleString("zh-CN")}
                </p>
              </div>
              <div>
                <StationObservations
                  key={`observations-${selected.id}`}
                  stationId={selected.id}
                />
                <DeviceInventory key={selected.id} stationId={selected.id} />
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

/** The workbench card folds the station list away; other pages show it beside the map. */
function MapListFrame({
  compact,
  total,
  children,
}: {
  compact: boolean;
  total: number;
  children: ReactNode;
}) {
  if (!compact) return <>{children}</>;
  return (
    <details className="map-list-fold">
      <summary>
        场站列表<span className="map-list-fold-count">（{total}）</span>
      </summary>
      {children}
    </details>
  );
}
