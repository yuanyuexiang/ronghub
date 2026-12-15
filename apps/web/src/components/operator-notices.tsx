"use client";

import { useEffect, useState } from "react";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
import { Pager, QueryBar, RowLink, TableToolbar } from "./list-kit";
import { useCapability } from "./permissions";

const initial = { q: "", pushed_from: "", pushed_to: "", replied: "" };
const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "short",
  timeStyle: "short",
  hour12: false,
});

export function OperatorNotices({
  busy,
  onOpen,
  refreshKey,
}: {
  busy: boolean;
  /** `reply` opens the detail with the reply form ready (prototype 回复 action). */
  onOpen: (id: number, reply?: boolean) => void;
  refreshKey: number;
}) {
  const canExport = useCapability("content.notice_export");
  const canReply = useCapability("content.reply");
  const revision = usePageRefresh();
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState({ ...initial, page: 1 });
  const [pageSize, setPageSize] = useState(10);
  const [result, setResult] = useState<ApiSchemas["OperatorNoticePage"]>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const { page, ...filters } = query;
  const exportParams = new URLSearchParams(
    Object.entries(filters).filter(([, value]) => value !== ""),
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setResult(undefined);

    typedApi
      .GET("/api/v1/content/operator-notices", {
        params: {
          query: {
            q: query.q,
            pushed_from: query.pushed_from || undefined,
            pushed_to: query.pushed_to || undefined,
            replied:
              query.replied === "" ? undefined : query.replied === "true",
            page: query.page,
            page_size: pageSize,
          },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "通知读取失败"));
        const last = Math.max(1, Math.ceil(data.total / pageSize));
        if (query.page > last) {
          setQuery({ ...query, page: last });
          return;
        }
        setResult(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "通知读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [query, pageSize, refreshKey, revision]);

  return (
    <section className="panel operator-notice-inbox" aria-label="通知办理列表">
      <div className="panel-title">
        <h2>通知</h2>
      </div>
      <QueryBar
        busy={busy || loading}
        searchLabel="查询通知"
        onSearch={() => setQuery({ ...draft, page: 1 })}
        onReset={() => {
          setDraft(initial);
          setQuery({ ...initial, page: 1 });
        }}
      >
        <label>
          标题
          <input
            aria-label="通知标题"
            placeholder="请输入标题"
            value={draft.q}
            maxLength={150}
            onChange={(e) => setDraft({ ...draft, q: e.target.value })}
          />
        </label>
        <div className="query-range">
          <span className="query-range-label">推送时间</span>
          <input
            type="date"
            aria-label="推送日期起（北京）"
            max={draft.pushed_to || "9999-12-30"}
            value={draft.pushed_from}
            onChange={(e) => setDraft({ ...draft, pushed_from: e.target.value })}
          />
          <em>至</em>
          <input
            type="date"
            aria-label="推送日期止（北京）"
            min={draft.pushed_from || undefined}
            max="9999-12-30"
            value={draft.pushed_to}
            onChange={(e) => setDraft({ ...draft, pushed_to: e.target.value })}
          />
        </div>
        <label>
          回复状态
          <select
            aria-label="回复状态"
            value={draft.replied}
            onChange={(e) => setDraft({ ...draft, replied: e.target.value })}
          >
            <option value="">全部</option>
            <option value="false">未回复</option>
            <option value="true">已回复</option>
          </select>
        </label>
      </QueryBar>
      {canExport && result && !loading && (
        <TableToolbar>
          <a
            className="outline export-link"
            aria-label="导出通知清单"
            href={`/api/v1/content/operator-notices/export?${exportParams}`}
          >
            导出
          </a>
        </TableToolbar>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {loading && (
        <p className="empty" role="status">
          正在读取通知…
        </p>
      )}
      {result && (
        <>
          {result.items.length ? (
            <div className="table-wrap">
              <table className="fit-table">
                <thead>
                  <tr>
                    <th>标题</th>
                    <th>推送时间</th>
                    <th>回复状态</th>
                    <th>回复时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {result.items.map((row) => (
                    <tr key={row.article_id}>
                      <td className="wide">{row.title}</td>
                      <td className="cell-meta">{clock.format(new Date(row.pushed_at))}</td>
                      <td className="nowrap">
                        <em className={row.reply_count ? "green" : "amber"}>
                          {row.reply_count ? "已回复" : "未回复"}
                        </em>
                      </td>
                      <td className="cell-meta">{row.latest_reply_at ? clock.format(new Date(row.latest_reply_at)) : "—"}</td>
                      <td className="nowrap">
                        <div className="row-links">
                          <RowLink disabled={busy} onClick={() => onOpen(row.article_id)}>
                            详情
                          </RowLink>
                          {canReply && (
                            <RowLink disabled={busy} onClick={() => onOpen(row.article_id, true)}>
                              回复
                            </RowLink>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="empty">暂无符合条件的通知</p>
          )}
          <Pager
            page={page}
            pageSize={pageSize}
            total={result.total}
            busy={busy || loading}
            onPage={(next) => setQuery({ ...query, page: next })}
            onPageSize={(size) => {
              setPageSize(size);
              setQuery({ ...query, page: 1 });
            }}
          />
        </>
      )}
    </section>
  );
}
