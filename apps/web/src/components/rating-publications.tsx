"use client";
import { Pager, QueryBar, Stars } from "./list-kit";
import { RatingStationField, type RatingStationFilter } from "./rating-station-filter";
import { usePageRefresh } from "./page-refresh";
import { useEffect, useRef, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";

type Publication = ApiSchemas["RatingPublication"];
export const resultStates: Record<string, string> = {
  valid: "有效",
  evaluating: "评星中",
  expired: "已到期",
  delisted: "已摘牌",
  validity_unknown: "有效期未确认",
  inactive: "场站不符合条件",
  superseded: "已被新结果替代",
  unpublished: "未公示",
};
export function usePreferredRatingStation(enabled: boolean) {
  const [station, setStation] = useState<{ id: number; name: string } | null>();

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    typedApi
      .GET("/api/v1/ratings/publications", {
        params: { query: { result_state: "valid", page_size: 1 } },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        const result = data?.items[0];
        setStation(result ? { id: result.station_id, name: result.station_name } : null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setStation(null);
      });
    return () => controller.abort();
  }, [enabled]);

  return enabled ? station : null;
}

export function RatingPublications({
  revision,
  onOpen,
  busy,
  title = "星级公示查询",
  testIdPrefix = "publication",
  layout = "cards",
}: {
  revision: number;
  onOpen: (id: number) => void;
  busy: boolean;
  title?: string;
  layout?: "cards" | "table";
  testIdPrefix?: string;
}) {
  const [query, setQuery] = useState<RatingStationFilter>({ q: "" });
  const [state, setState] = useState("");
  const [stars, setStars] = useState("");
  const [filters, setFilters] = useState<{
    q: string; result_state: string; stars: string; station_type: string; station_id?: number;
  }>({
    q: "",
    result_state: "",
    stars: "",
    station_type: "",
  });
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<Publication[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const pageRefreshRevision = usePageRefresh();
  useEffect(() => {
    const id = ++sequence.current;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    typedApi
      .GET("/api/v1/ratings/publications", {
        params: {
          query: {
            ...filters,
            page,
            page_size: 6,
            stars: filters.stars ? Number(filters.stars) : undefined,
          },
        },
        cache: "no-store",
        signal: controller.signal,
      })
      .then((result) => {
        if (!result.data)
          throw new Error(apiError(result.error, "公示查询失败"));
        if (id === sequence.current) {
          setItems(result.data.items);
          setTotal(result.data.total);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted && id === sequence.current)
          setError(e.message);
      })
      .finally(() => {
        if (id === sequence.current) setLoading(false);
      });
    return () => controller.abort();
  }, [filters, page, revision, pageRefreshRevision]);
  return (
    <section
      className={`panel ${layout === "table" ? "rating-result-panel record-list" : ""}`}
    >
      <div className="panel-title">
        <h2>{title}</h2>
      </div>
      <QueryBar
        busy={loading}
        searchLabel="查询公示"
        onSearch={() => {
          setPage(1);
          setFilters({
            ...filters,
            q: query.stationId ? "" : query.q.trim(),
            station_id: query.stationId,
            result_state: state,
            stars,
          });
        }}
        onReset={() => {
          setQuery({ q: "" });
          setState("");
          setStars("");
          setPage(1);
          setFilters({ q: "", result_state: "", stars: "", station_type: "" });
        }}
        more={
          <>
            <label>
              场站种类
              <select
                aria-label="公示场站种类"
                value={filters.station_type}
                onChange={(event) => {
                  setPage(1);
                  setFilters({ ...filters, station_type: event.target.value });
                }}
              >
                <option value="">全部</option>
                <option value="charging">充电站</option>
                <option value="swapping">换电站</option>
              </select>
            </label>
            <label>
              有效星级
              <select aria-label="公示有效星级" value={stars} onChange={(e) => setStars(e.target.value)}>
                <option value="">全部</option>
                {[0, 1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n}星
                  </option>
                ))}
              </select>
            </label>
          </>
        }
      >
        <RatingStationField
          ariaLabel="公示场站企业"
          view="publications"
          value={query}
          onChange={setQuery}
        />
        <label>
          评星状态
          <select aria-label="公示结果状态" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">全部</option>
            {["valid", "expired", "delisted", "validity_unknown", "inactive", "evaluating"].map((key) => (
              <option key={key} value={key}>
                {resultStates[key]}
              </option>
            ))}
          </select>
        </label>
      </QueryBar>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {loading ? (
        <p className="empty" role="status">
          正在查询公示结果…
        </p>
      ) : (
        <>
          {layout === "table" ? (
            <div className="table-wrap">
              <table className="fit-table">
                <thead>
                  <tr>
                    {[
                      "场站 / 运营商",
                      "当前有效星级",
                      "评定状态",
                      "有效期至",
                      "操作",
                    ].map((label) => (
                      <th key={label}>{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {items.map((row) => (
                    <tr key={row.id} data-testid={`${testIdPrefix}-${row.id}`}>
                      <td>
                        {row.station_name}
                        <small>{row.operator_name}</small>
                      </td>
                      <td>
                        {row.effective_stars === null
                          ? "未确认"
                          : `${row.effective_stars} 星`}
                      </td>
                      <td>{resultStates[row.result_state]}</td>
                      <td>{row.valid_until ?? "未确认"}</td>
                      <td>
                        <button
                          className="outline"
                          disabled={busy}
                          onClick={() => onOpen(row.id)}
                        >
                          管理评定结果
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="publication-grid prototype-cards">
              {items.map((a) => {
                const badge =
                  a.result_state === "delisted"
                    ? "已摘牌"
                    : a.result_state === "evaluating"
                      ? "评星中"
                      : a.effective_stars
                        ? `${"一二三四五"[a.effective_stars - 1]}星`
                        : resultStates[a.result_state];
                return (
                  <article className="publication-card" key={a.id} data-testid={`${testIdPrefix}-${a.id}`}>
                    <header>
                      <h3>{a.station_name}</h3>
                      <span className="type-chip">
                        {a.station_type === "swapping" ? "换电站" : a.station_type === "mixed" ? "充换电站" : "充电站"}
                      </span>
                    </header>
                    <div className="publication-body">
                      <div>
                        <span className={a.result_state === "valid" ? "star-badge" : "star-badge muted"}>
                          {badge}
                        </span>
                        {a.show_association_mark && <small className="association-mark">协会认证</small>}
                        <small className="muted demo-rating-note">
                          {a.result_state === "valid" && a.effective_stars
                            ? `演示评定 ${a.effective_stars} 星`
                            : "当前有效星级 0"}
                        </small>
                      </div>
                      <div className="photo-slot" aria-hidden>
                        {a.effective_stars ? <Stars value={a.effective_stars} /> : "—"}
                      </div>
                    </div>
                    <dl>
                      <div>
                        <dt>运营企业：</dt>
                        <dd>{a.operator_name}</dd>
                      </div>
                      <div>
                        <dt>场站地址：</dt>
                        <dd>{a.address || "—"}</dd>
                      </div>
                    </dl>
                    <footer>
                      <span>有效期至：{a.valid_until ?? "未确认"}</span>
                      <button
                        type="button"
                        className="link-cell"
                        aria-label={`查看评定档案 ${a.station_name}`}
                        disabled={busy}
                        onClick={() => onOpen(a.id)}
                      >
                        评定档案
                      </button>
                    </footer>
                  </article>
                );
              })}
            </div>
          )}
          {!error && !items.length && <p className="empty">暂无符合条件的公示结果</p>}
          <Pager page={page} pageSize={6} total={total} busy={loading} onPage={setPage} />
        </>
      )}
    </section>
  );
}
