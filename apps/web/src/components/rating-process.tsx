"use client";
import { useEffect, useRef, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability } from "./permissions";
import { usePageRefresh } from "./page-refresh";
import { Pager, QueryBar, RowLink, Stars, TableToolbar } from "./list-kit";
import {
  RatingStationField,
  type RatingStationFilter,
} from "./rating-station-filter";
const actions = {
  review: "人工复核",
  publish: "结果公示",
  reject: "驳回申请",
  delist: "摘牌",
  supersede: "新结果替代",
} as const;
type ProcessFilters = RatingStationFilter & {
  action: "" | keyof typeof actions;
};
const empty: ProcessFilters = { q: "", action: "" };
const statuses: Record<string, string> = {
  draft: "草稿",
  submitted: "待评审",
  reviewed: "已复核",
  published: "已公示",
  rejected: "已驳回",
  withdrawn: "已撤回",
  delisted: "已摘牌",
  superseded: "已替代",
};
const clock = (value: string) =>
  new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
export function RatingProcess({
  onOpen,
  busy,
  title = "评审过程管理",
}: {
  onOpen: (id: number) => void;
  busy: boolean;
  title?: string;
}) {
  const [draft, setDraft] = useState(empty);
  const [pageSize, setPageSize] = useState(10);
  const [query, setQuery] = useState({ ...draft, page: 1 });
  const [data, setData] = useState<ApiSchemas["RatingProcessPage"] | null>(
      null,
    ),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const canExport = useCapability("ratings.export");
  const [exporting, setExporting] = useState(false);
  async function download() {
    setExporting(true);
    setError("");
    try {
      const { data, error } = await typedApi.GET(
        "/api/v1/ratings/process/export",
        {
          parseAs: "blob",
          cache: "no-store",
          params: {
            query: {
              q: query.stationId ? "" : query.q.trim(),
              action: query.action,
              station_id: query.stationId,
            },
          },
        },
      );
      if (!data) throw Error(apiError(error, "评审过程导出失败"));
      const url = URL.createObjectURL(data),
        anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "ronghub-rating-process.csv";
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setError(error instanceof Error ? error.message : "评审过程导出失败");
    } finally {
      setExporting(false);
    }
  }
  const revision = usePageRefresh(),
    generation = useRef(0);
  useEffect(() => {
    const request = ++generation.current,
      controller = new AbortController();
    setLoading(true);
    setError("");
    setData(null);
    typedApi
      .GET("/api/v1/ratings/process", {
        signal: controller.signal,
        cache: "no-store",
        params: {
          query: {
            q: query.stationId ? "" : query.q.trim(),
            action: query.action,
            station_id: query.stationId,
            page: query.page,
            page_size: pageSize,
          },
        },
      })
      .then(({ data, error }) => {
        if (!data) throw Error(apiError(error, "评审过程读取失败"));
        if (generation.current === request) {
          const last = Math.max(1, Math.ceil(data.total / pageSize));
          if (query.page > last) setQuery({ ...query, page: last });
          else setData(data);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted && generation.current === request)
          setError(e instanceof Error ? e.message : "评审过程读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted && generation.current === request)
          setLoading(false);
      });
    return () => controller.abort();
  }, [query, pageSize, revision]);
  const stars = (value: number | null | undefined) =>
    value == null ? "—" : value === 0 ? "0星" : <Stars value={value} />;
  return (
    <section
      className="panel rating-process-panel record-list"
      aria-label="评审过程记录"
    >
      <div className="panel-title">
        <h2>{title}</h2>
      </div>
      <QueryBar
        busy={loading || busy}
        searchLabel="查询评审过程"
        resetLabel="重置评审过程"
        onSearch={() => setQuery({ ...draft, page: 1 })}
        onReset={() => {
          setDraft(empty);
          setQuery({ ...empty, page: 1 });
        }}
        more={
          <label>
            评定动作
            <select
              aria-label="评审过程动作"
              value={draft.action}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  action: e.target.value as ProcessFilters["action"],
                })
              }
            >
              <option value="">全部</option>
              {Object.entries(actions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        }
      >
        <RatingStationField
          ariaLabel="评审过程场站企业"
          view="process"
          value={draft}
          onChange={(station) => setDraft({ ...station, action: draft.action })}
        />
      </QueryBar>
      {canExport && (
        <TableToolbar>
          <button
            className="outline"
            aria-label="导出评审过程"
            disabled={busy || loading || exporting}
            onClick={() => void download()}
          >
            导出
          </button>
        </TableToolbar>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {data && data.items.length > 0 && (
        <>
          {query.stationId && (
            <h3 className="rating-process-context">{query.q}</h3>
          )}
          <div
            className="table-wrap rating-process-table"
            role="region"
            aria-label="评审过程表格"
            tabIndex={0}
          >
            <table className="fit-table" aria-label="场站评审过程">
              <thead>
                <tr>
                  {!query.stationId && <th scope="col">场站名称</th>}
                  {[
                    "评定时间",
                    "评定人",
                    "修改前星级",
                    "修改后星级",
                    "修改后有效期",
                    "星级状态",
                    "评定动作",
                    "操作",
                  ].map((name) => (
                    <th key={name} scope="col">
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.id}>
                    {!query.stationId && (
                      <td className="record-list-key">{row.station_name}</td>
                    )}
                    <td className="rating-process-time cell-meta">
                      {clock(row.created_at)}
                    </td>
                    <td>{row.actor_username}</td>
                    <td className="stars-cell">
                      {row.snapshot_recorded ? stars(row.before?.stars) : "—"}
                    </td>
                    <td className="stars-cell">
                      {row.snapshot_recorded ? stars(row.after?.stars) : "—"}
                    </td>
                    <td>
                      {(row.snapshot_recorded && row.after?.valid_until) || "—"}
                    </td>
                    <td>
                      {row.after?.status
                        ? (statuses[row.after.status] ?? row.after.status)
                        : "—"}
                    </td>
                    <td>
                      {actions[row.action as keyof typeof actions] ??
                        row.action}
                    </td>
                    <td>
                      <div className="row-links">
                        <RowLink
                          disabled={busy}
                          title={`查看评定档案 RATE-${row.application_id}`}
                          onClick={() => onOpen(row.application_id)}
                        >
                          查看档案
                        </RowLink>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {loading ? (
        <p role="status" className="empty">
          正在读取评审过程…
        </p>
      ) : !error && data?.total === 0 ? (
        <p className="empty">当前条件下没有评审过程记录</p>
      ) : null}
      <Pager
        page={query.page}
        pageSize={pageSize}
        onPageSize={(size) => {
          setPageSize(size);
          setQuery({ ...query, page: 1 });
        }}
        total={data?.total ?? 0}
        showTotal={data !== null}
        busy={loading || busy}
        onPage={(page) => setQuery({ ...query, page })}
        prevLabel="评审过程上一页"
        nextLabel="评审过程下一页"
      />
    </section>
  );
}
