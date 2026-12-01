"use client";
import { usePageRefresh } from "./page-refresh";
import { FormEvent, useEffect, useState } from "react";
import { apiFetch } from "../lib/api-fetch";
import { Download } from "lucide-react";
import { useCapability } from "./permissions";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";

type Result = ApiSchemas["AuditPage"];
type Filters = {
  actor: string;
  action: string;
  menu: string;
  object_id: string;
  start_at: string;
  end_at: string;
};
const empty: Filters = {
  actor: "",
  action: "",
  menu: "",
  object_id: "",
  start_at: "",
  end_at: "",
};
function filterParams(filters: Filters) {
  return {
    actor: filters.actor.trim(),
    action: filters.action.trim(),
    menu: filters.menu,
    object_id: filters.object_id ? Number(filters.object_id) : undefined,
    start_at: filters.start_at
      ? new Date(filters.start_at).toISOString()
      : undefined,
    end_at: filters.end_at ? new Date(filters.end_at).toISOString() : undefined,
  };
}

export function AuditPanel() {
  const canExport = useCapability("audits.export");
  const [draft, setDraft] = useState(empty);
  const [query, setQuery] = useState({ filters: empty, page: 1 });
  const [data, setData] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [menus, setMenus] = useState<Result["menus"]>({});
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const pageRefreshRevision = usePageRefresh();
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    setExportError("");
    setData(null);
    typedApi
      .GET("/api/v1/audits", {
        params: {
          query: {
            page: query.page,
            page_size: 20,
            ...filterParams(query.filters),
          },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data: body, error }) => {
        if (!body) throw new Error(apiError(error, "日志查询失败"));
        if (!controller.signal.aborted) {
          setData(body);
          setMenus(body.menus);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : "日志加载失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [query, pageRefreshRevision]);
  async function download() {
    setExporting(true);
    setExportError("");
    try {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filterParams(query.filters))) {
        if (value !== undefined && value !== "") params.set(key, String(value));
      }
      const response = await apiFetch(`/api/v1/audits/export?${params}`, {
        cache: "no-store",
      });
      if (!response.ok)
        throw new Error(apiError(await response.json(), "操作日志导出失败"));
      if (!response.headers.get("content-type")?.startsWith("text/csv"))
        throw new Error("未收到CSV文件，请重新导出");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "ronghub-audit.csv";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setExportError(
        error instanceof Error ? error.message : "操作日志导出失败",
      );
    } finally {
      setExporting(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (
      draft.start_at &&
      draft.end_at &&
      new Date(draft.start_at) >= new Date(draft.end_at)
    ) {
      setError("结束时间须晚于开始时间");
      return;
    }
    setQuery({ filters: { ...draft }, page: 1 });
  }
  const input = (key: keyof Filters, label: string, type = "text") => (
    <label>
      {label}
      <input
        aria-label={label}
        type={type}
        min={type === "number" ? 1 : undefined}
        maxLength={100}
        value={draft[key]}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
      />
    </label>
  );
  return (
    <section className="panel audit-panel">
      <div className="panel-title">
        <div>
          <h2>日志记录</h2>
          <p>按业务模块、操作人和时间查询已提交的审计记录。</p>
        </div>
        {canExport && (
          <button
            type="button"
            className="outline"
            disabled={busy || exporting || !data}
            onClick={download}
          >
            <Download size={16} aria-hidden="true" />
            {exporting ? "正在导出…" : "导出操作日志"}
          </button>
        )}
      </div>
      <form onSubmit={submit} className="audit-filters">
        {input("actor", "操作人账号")}
        {input("action", "动作代码")}
        <label>
          业务模块
          <select
            aria-label="操作日志业务模块"
            value={draft.menu}
            onChange={(event) =>
              setDraft({ ...draft, menu: event.target.value })
            }
          >
            <option value="">全部业务</option>
            {Object.entries(menus).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {input("object_id", "业务对象编号", "number")}
        {input("start_at", "开始时间", "datetime-local")}
        {input("end_at", "结束时间", "datetime-local")}
        <div className="action-row audit-filter-actions">
          <button className="primary" disabled={busy}>
            查询日志
          </button>
          <button
            type="button"
            className="outline"
            disabled={busy}
            onClick={() => {
              setDraft(empty);
              setQuery({ filters: empty, page: 1 });
            }}
          >
            重置条件
          </button>
        </div>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {exportError && (
        <p className="error" role="alert">
          {exportError}
        </p>
      )}
      {busy && <p role="status">正在加载日志…</p>}
      {data && (
        <>
          <p className="muted">
            {data.notice}{" "}
            时间按本机时区输入，列表按北京时间显示。结束时间不含该时刻。
            {canExport && "导出使用已查询条件，最多 10,000 条。"}
          </p>
          <div className="table-wrap">
            <table className="aligned-records">
              <thead>
                <tr>
                  <th>时间（北京）</th>
                  <th>操作人</th>
                  <th>业务模块</th>
                  <th>动作 / 对象</th>
                  <th>记录结果</th>
                  <th>安全详情</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      {new Intl.DateTimeFormat("zh-CN", {
                        timeZone: "Asia/Shanghai",
                        dateStyle: "short",
                        timeStyle: "medium",
                      }).format(new Date(item.created_at))}
                    </td>
                    <td>{item.actor}</td>
                    <td>{item.menu}</td>
                    <td>
                      {item.action}
                      <br />
                      对象：{item.object_id ?? "—"} · 日志 #{item.id}
                    </td>
                    <td>已提交成功</td>
                    <td>
                      {Object.keys(item.detail).length ? (
                        <details>
                          <summary>查看结构化详情</summary>
                          <pre
                            style={{
                              maxWidth: 360,
                              maxHeight: 320,
                              overflow: "auto",
                              whiteSpace: "pre-wrap",
                              overflowWrap: "anywhere",
                            }}
                          >
                            {JSON.stringify(item.detail, null, 2)}
                          </pre>
                        </details>
                      ) : (
                        "无可展示字段"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!data.items.length && <p>当前条件下没有操作日志</p>}
          <div className="action-row">
            <button
              className="outline"
              disabled={busy || query.page === 1}
              onClick={() => setQuery({ ...query, page: query.page - 1 })}
            >
              日志上一页
            </button>
            <span>
              第{query.page}页 · 共{data.total}条
            </span>
            <button
              className="outline"
              disabled={busy || query.page * 20 >= data.total}
              onClick={() => setQuery({ ...query, page: query.page + 1 })}
            >
              日志下一页
            </button>
          </div>
        </>
      )}
    </section>
  );
}
