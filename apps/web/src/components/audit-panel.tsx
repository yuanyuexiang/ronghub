"use client";
import { ChevronDown } from "lucide-react";
import { usePageRefresh } from "./page-refresh";
import { useEffect, useState } from "react";
import { apiFetch } from "../lib/api-fetch";
import { useCapability } from "./permissions";
import { Pager, QueryBar, TableToolbar } from "./list-kit";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";

type Result = ApiSchemas["AuditPage"];
type Filters = {
  actor: string;
  operationType: string;
  menu: string;
  object_id: string;
  start_at: string;
  end_at: string;
};
const empty: Filters = {
  actor: "",
  operationType: "",
  menu: "",
  object_id: "",
  start_at: "",
  end_at: "",
};
const recent = (): Filters => ({ ...empty, start_at: day(-30), end_at: day() });
const DATE_LABEL = "默认近 31 天 · 北京时间";

const DETAIL_LABELS: Record<string, string> = {
  status: "状态",
  progress: "办理进度",
  enabled: "启用状态",
  archived: "归档状态",
  target_username: "目标账号",
  role_profile_id: "关联角色编号",
  allowed_districts: "授权区域",
  base_role: "基础角色",
  station_id: "场站编号",
  operator_id: "运营商编号",
  total_kwh: "电量（度）",
  base_amount: "汇算补贴（元）",
  adjusted_amount: "调整后补贴（元）",
  total_score: "总分",
  stars: "星级",
  count: "处理条数",
  rows: "导出条数",
  decision: "处理结论",
  due_at: "截止时间",
  start_date: "开始日期",
  end_date: "结束日期",
  valid_until: "有效期至",
  published_at: "发布时间",
};

const DETAIL_VALUES: Record<string, string> = {
  draft: "草稿",
  submitted: "已提交",
  pending_review: "待审核",
  approved: "已审核通过",
  rejected: "已驳回",
  approve: "通过",
  reject: "驳回",
  closed: "已关闭",
  published: "已发布",
  disbursed: "已登记发放",
  regulator: "监管端",
  association: "协会端",
  operator: "运营商端",
};

type Detail = ApiSchemas["AuditItem"]["detail"];

function asDetails(value: unknown): Detail {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Detail)
    : {};
}

function detailValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") {
    return key === "enabled"
      ? value
        ? "已启用"
        : "已停用"
      : value
        ? "是"
        : "否";
  }
  if (Array.isArray(value)) return value.join("、") || "—";
  if (
    typeof value === "string" &&
    ["status", "progress", "decision", "base_role"].includes(key)
  ) {
    return DETAIL_VALUES[value] ?? value;
  }
  return String(value);
}

function AuditDetails({ detail }: { detail: Detail }) {
  const before = asDetails(detail.before);
  const after = asDetails(detail.after);
  const changed = Object.entries(DETAIL_LABELS)
    .map(([key, label]) => ({
      key,
      label,
      previous: detailValue(key, before[key]),
      current: detailValue(key, after[key]),
    }))
    .filter(({ previous, current }) => previous !== current);
  const facts = Object.entries(DETAIL_LABELS).filter(
    ([key]) =>
      Object.hasOwn(detail, key) && detailValue(key, detail[key]) !== "—",
  );

  return (
    <div className="audit-entry-body">
      {changed.length > 0 && (
        <div className="audit-change-panel">
          <div className="audit-change-columns" aria-hidden="true">
            <span>变更字段</span>
            <span>变更前</span>
            <span>变更后</span>
          </div>
          <dl className="audit-entry-changes" aria-label="字段变更">
            {changed.map(({ key, label, previous, current }) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd>
                  <span className="sr-only">变更前 </span>
                  {previous}
                </dd>
                <dd className="audit-change-current">
                  <span aria-hidden="true">→</span>
                  <span>
                    <span className="sr-only">变更后 </span>
                    {current}
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {facts.length > 0 && (
        <dl className="audit-entry-facts" aria-label="记录信息">
          {facts.map(([key, label]) => (
            <div key={key}>
              <dt>{label}</dt>
              <dd>{detailValue(key, detail[key])}</dd>
            </div>
          ))}
        </dl>
      )}
      <details className="audit-entry-technical">
        <summary>技术详情</summary>
        <pre className="audit-detail">{JSON.stringify(detail, null, 2)}</pre>
      </details>
    </div>
  );
}

function AuditRow({ item }: { item: ApiSchemas["AuditItem"] }) {
  const [open, setOpen] = useState(false);
  const detailId = `audit-detail-${item.id}`;
  const hasDetail = Object.keys(item.detail).length > 0;

  return (
    <>
      <tr>
        <td>{item.operation_menu}</td>
        <td className="nowrap">{item.operation_type}</td>
        <td className="wide">
          {hasDetail ? (
            <button
              type="button"
              className="link-cell audit-entry"
              aria-expanded={open}
              aria-controls={open ? detailId : undefined}
              onClick={() => setOpen(!open)}
            >
              {item.summary}
              <ChevronDown size={16} aria-hidden="true" />
            </button>
          ) : (
            item.summary
          )}
        </td>
        <td className="nowrap">{item.actor}</td>
        <td className="nowrap" title="未记录来源 IP">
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
      {open && (
        <tr id={detailId} className="audit-detail-row">
          <td colSpan={6}>
            <AuditDetails detail={item.detail} />
          </td>
        </tr>
      )}
    </>
  );
}

const day = (offset = 0) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(
    new Date(Date.now() + offset * 86400000),
  );
function filterParams(filters: Filters) {
  return {
    actor: filters.actor.trim(),
    operation_type: filters.operationType,
    menu: filters.menu,
    object_id: filters.object_id ? Number(filters.object_id) : undefined,
    // Whole Beijing days; the end day is inclusive.
    start_at: filters.start_at
      ? `${filters.start_at}T00:00:00+08:00`
      : undefined,
    end_at: filters.end_at
      ? new Date(
          new Date(`${filters.end_at}T00:00:00+08:00`).getTime() + 86400000,
        ).toISOString()
      : undefined,
  };
}

export function AuditPanel() {
  const canExport = useCapability("audits.export");
  const [draft, setDraft] = useState(recent);
  const [query, setQuery] = useState(() => ({ filters: recent(), page: 1 }));
  const [pageSize, setPageSize] = useState(10);
  const [data, setData] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [menus, setMenus] = useState<Result["menus"]>({});
  const [types, setTypes] = useState<Result["operation_types"]>({});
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
            page_size: pageSize,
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
          setTypes(body.operation_types);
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
  }, [query, pageSize, pageRefreshRevision]);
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
    const filters = {
      ...draft,
      start_at: draft.start_at || day(-30),
      end_at: draft.end_at || day(),
    };
    if (filters.start_at > filters.end_at) {
      setError("结束日期须不早于开始日期");
      return;
    }
    setDraft(filters);
    setQuery({ filters, page: 1 });
  }
  return (
    <section aria-label="操作日志" className="panel audit-panel record-list">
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
              onChange={(e) =>
                setDraft({ ...draft, object_id: e.target.value })
              }
            />
          </label>
        }
      >
        <label>
          操作菜单
          <select
            aria-label="操作日志业务模块"
            value={draft.menu}
            onChange={(event) =>
              setDraft({ ...draft, menu: event.target.value })
            }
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
            value={draft.operationType}
            onChange={(e) =>
              setDraft({ ...draft, operationType: e.target.value })
            }
          >
            <option value="">全部</option>
            {Object.entries(types).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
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
          <span className="query-range-label">
            操作时间 <small>{DATE_LABEL}</small>
          </span>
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
          <div className="table-wrap audit-table-wrap">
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
                {!data.items.length && (
                  <tr>
                    <td colSpan={6} className="audit-empty">
                      当前条件下没有操作日志
                    </td>
                  </tr>
                )}
                {data.items.map((item) => (
                  <AuditRow key={item.id} item={item} />
                ))}
              </tbody>
            </table>
          </div>
          <Pager
            page={query.page}
            pageSize={pageSize}
            onPageSize={(size) => {
              setPageSize(size);
              setQuery({ ...query, page: 1 });
            }}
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
