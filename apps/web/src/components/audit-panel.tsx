"use client";
import { usePageRefresh } from "./page-refresh";
import { useEffect, useState } from "react";
import { apiFetch } from "../lib/api-fetch";
import { useCapability } from "./permissions";
import { Pager, QueryBar, TableToolbar } from "./list-kit";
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
const recent = (): Filters => ({ ...empty, start_at: day(-30), end_at: day() });
// Prototype _Ot7tc2Oo: 操作菜单 shows at most two menu levels; 操作类型 is the verb.
const MENU_PATHS: [string[], string][] = [
  [["auth", "login", "logout", "password", "phone"], "登录"],
  [["account", "accounts", "staff_application"], "权限管理-账号管理"],
  [["role", "roles"], "权限管理-角色管理"],
  [["registration", "registrations", "company", "companies"], "场站信息管理-场站运营商管理"],
  [["application", "applications"], "场站信息管理-接入管理"],
  [["station", "stations", "sync"], "场站信息管理-场站数据同步与场站信息查询"],
  [["inspection", "inspections"], "智慧安全监管-巡检任务管理"],
  [["hazard", "hazards"], "智慧安全监管-隐患督办管理"],
  [["subsidy"], "补贴管理-补贴申请记录"],
  [["rating", "ratings"], "星级评价管理-企业申报"],
  [["alert", "alerts"], "预警中心-告警配置"],
  [["orders", "statistics"], "统计分析"],
  [["article", "content"], "信息发布"],
  [["audits"], "操作日志"],
  [["presentation"], "系统初始化"],
];
const VERBS: [string, string][] = [
  ["create", "新增"],
  ["annual_create", "新增"],
  ["standard_create", "新增"],
  ["edit", "修改"],
  ["update", "修改"],
  ["status", "启停"],
  ["delete", "删除"],
  ["remove", "删除"],
  ["submit", "提交"],
  ["withdraw", "撤回"],
  ["review", "审核"],
  ["batch_review", "批量审核"],
  ["approve", "审核通过"],
  ["reject", "驳回"],
  ["publish", "发布"],
  ["export", "导出"],
  ["close", "关闭"],
  ["reply", "回复"],
  ["return", "退回"],
  ["assign", "下发"],
  ["adjust", "调整金额"],
  ["disburse", "登记发放"],
  ["enqueue", "同步"],
  ["login", "登录"],
  ["logout", "退出"],
  ["seed", "初始化"],
  ["content", "初始化"],
];
function operationMenu(action: string, fallback: string) {
  const head = action.split(".")[0];
  return MENU_PATHS.find(([prefixes]) => prefixes.includes(head))?.[1] ?? fallback;
}
function operationType(action: string) {
  const verb = action.split(".").slice(1).join(".");
  return VERBS.find(([key]) => key === verb)?.[1] ?? (verb || "操作");
}
const day = (offset = 0) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(
    new Date(Date.now() + offset * 86400000),
  );
function filterParams(filters: Filters) {
  return {
    actor: filters.actor.trim(),
    verb: filters.action.trim(),
    menu: filters.menu,
    object_id: filters.object_id ? Number(filters.object_id) : undefined,
    // Whole Beijing days; the end day is inclusive.
    start_at: filters.start_at ? `${filters.start_at}T00:00:00+08:00` : undefined,
    end_at: filters.end_at
      ? new Date(new Date(`${filters.end_at}T00:00:00+08:00`).getTime() + 86400000).toISOString()
      : undefined,
  };
}

export function AuditPanel() {
  const canExport = useCapability("audits.export");
  const [draft, setDraft] = useState(recent);
  const [query, setQuery] = useState(() => ({ filters: recent(), page: 1 }));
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
  function submit() {
    if (draft.start_at && draft.end_at && draft.start_at > draft.end_at) {
      setError("结束日期须不早于开始日期");
      return;
    }
    if (draft.start_at && draft.start_at < day(-30)) {
      setError("平台至多保存1月内（31天）的操作日志，请选择近31天内的日期");
      return;
    }
    setQuery({ filters: { ...draft }, page: 1 });
  }
  return (
    <section className="panel audit-panel record-list">
      <div className="panel-title">
        <h2>系统操作日志</h2>
      </div>
      <p className="audit-retention">注意事项：平台至多保存1月内（31天）的操作日志</p>
      <QueryBar
        busy={busy}
        searchLabel="查询日志"
        resetLabel="重置条件"
        onSearch={() => submit()}
        onReset={() => {
          setDraft(recent());
          setQuery({ filters: recent(), page: 1 });
        }}
        more={
          <label>
            对象编号
            <input
              aria-label="业务对象编号"
              type="number"
              min={1}
              value={draft.object_id}
              onChange={(e) => setDraft({ ...draft, object_id: e.target.value })}
            />
          </label>
        }
      >
        <label>
          操作菜单
          <select
            aria-label="操作日志业务模块"
            value={draft.menu}
            onChange={(event) => setDraft({ ...draft, menu: event.target.value })}
          >
            <option value="">全部</option>
            {Object.entries(menus).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          操作类型
          <select
            aria-label="操作类型"
            value={draft.action}
            onChange={(e) => setDraft({ ...draft, action: e.target.value })}
          >
            <option value="">全部</option>
            {VERBS.filter(([, label], i) => VERBS.findIndex(([, l]) => l === label) === i).map(
              ([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ),
            )}
          </select>
        </label>
        <label>
          操作者账号
          <input
            aria-label="操作人账号"
            placeholder="请输入操作者账号"
            maxLength={100}
            value={draft.actor}
            onChange={(e) => setDraft({ ...draft, actor: e.target.value })}
          />
        </label>
        <div className="query-range">
          <span className="query-range-label">操作时间</span>
          <input
            aria-label="开始时间"
            type="date"
            min={day(-30)}
            max={day()}
            value={draft.start_at}
            onChange={(e) => setDraft({ ...draft, start_at: e.target.value })}
          />
          <em>至</em>
          <input
            aria-label="结束时间"
            type="date"
            min={day(-30)}
            max={day()}
            value={draft.end_at}
            onChange={(e) => setDraft({ ...draft, end_at: e.target.value })}
          />
        </div>
      </QueryBar>
      {canExport && (
        <TableToolbar>
          <button
            type="button"
            className="primary"
            aria-label="导出操作日志"
            title="使用已查询条件，最多 10,000 条"
            disabled={busy || exporting || !data}
            onClick={download}
          >
            {exporting ? "正在导出…" : "导出"}
          </button>
        </TableToolbar>
      )}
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
          <div className="table-wrap">
            <table className="fit-table">
              <thead>
                <tr>
                  <th>操作菜单</th>
                  <th>操作类型</th>
                  <th>操作内容</th>
                  <th>操作者账号</th>
                  <th>IP</th>
                  <th>操作时间</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => (
                  <tr key={item.id}>
                    <td>{operationMenu(item.action, item.menu)}</td>
                    <td className="nowrap">{operationType(item.action)}</td>
                    <td className="wide">
                      {Object.keys(item.detail).length ? (
                        <details>
                          <summary>
                            {item.object_id ? `对象 #${item.object_id}` : "查看内容"}
                          </summary>
                          <pre className="audit-detail">{JSON.stringify(item.detail, null, 2)}</pre>
                        </details>
                      ) : item.object_id ? (
                        `对象 #${item.object_id}`
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="nowrap">{item.actor}</td>
                    <td className="nowrap" title="历史来源 IP 未留存">
                      —
                    </td>
                    <td>
                      {new Intl.DateTimeFormat("zh-CN", {
                        timeZone: "Asia/Shanghai",
                        dateStyle: "short",
                        timeStyle: "medium",
                      }).format(new Date(item.created_at))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!data.items.length && <p className="empty">当前条件下没有操作日志</p>}
          <Pager
            page={query.page}
            pageSize={20}
            total={data.total}
            busy={busy}
            onPage={(page) => setQuery({ ...query, page })}
            prevLabel="日志上一页"
            nextLabel="日志下一页"
          />
        </>
      )}
    </section>
  );
}
