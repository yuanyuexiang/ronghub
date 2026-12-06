"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { requestKey } from "../lib/request-key";
import { usePageRefresh } from "./page-refresh";
import { RichEditor } from "./rich-editor";
import { ConfirmDialog } from "./list-kit";

type Plan = ApiSchemas["InspectionPlanDetail"];
type Draft = ApiSchemas["InspectionPlanSummary"];
type OperatorNode = ApiSchemas["InspectionPlanOperatorOption"];
type Target = { id: number; name: string; operatorId: number | null; operatorName: string };

const LIMIT = 100;
const stamp = (value: string | null) =>
  value
    ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })
    : "—";
function localInput(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function stationsOf(operatorId: number, q: string, signal?: AbortSignal) {
  const out: Target[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await typedApi.GET("/api/v1/inspection-plans/stations", {
      params: { query: { q, operator_id: operatorId, page, page_size: LIMIT } },
      cache: "no-store",
      signal,
    });
    if (!data) throw new Error(apiError(error, "运营商场站读取失败"));
    out.push(
      ...data.items.map((item) => ({
        id: item.id,
        name: item.name,
        operatorId: item.operator_id,
        operatorName: item.operator_name,
      })),
    );
    if (page * LIMIT >= data.total) break;
  }
  return out;
}

/** Prototype 3LqHbqAob 任务站点: operators expand to their stations; both levels multi-select. */
function TargetTree({
  selected,
  disabled,
  onChange,
}: {
  selected: Target[];
  disabled: boolean;
  onChange: (next: Target[]) => void;
}) {
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [operators, setOperators] = useState<OperatorNode[]>([]);
  const [open, setOpen] = useState<Record<number, Target[] | "loading">>({});
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState("");
  const refresh = usePageRefresh();
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setProblem("");
    setOpen({});
    typedApi
      .GET("/api/v1/inspection-plans/operators", {
        params: { query: { q: query } },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "运营商读取失败"));
        setOperators(data.items);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setProblem(e instanceof Error ? e.message : "运营商读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [query, refresh]);
  const chosen = new Set(selected.map((t) => t.id));
  async function expand(node: OperatorNode) {
    if (open[node.id]) {
      setOpen(({ [node.id]: _closed, ...rest }) => rest);
      return;
    }
    setOpen((old) => ({ ...old, [node.id]: "loading" }));
    try {
      const items = await stationsOf(node.id, query);
      setOpen((old) => ({ ...old, [node.id]: items }));
    } catch (e) {
      setOpen(({ [node.id]: _failed, ...rest }) => rest);
      setProblem(e instanceof Error ? e.message : "运营商场站读取失败");
    }
  }
  function add(items: Target[]) {
    const fresh = items.filter((t) => !chosen.has(t.id));
    if (selected.length + fresh.length > LIMIT) {
      setProblem(`单次最多选择 ${LIMIT} 个场站，请分批下发`);
      return;
    }
    setProblem("");
    onChange([...selected, ...fresh]);
  }
  async function toggleOperator(node: OperatorNode, checked: boolean) {
    const loaded = open[node.id];
    const items = Array.isArray(loaded) ? loaded : await stationsOf(node.id, query).catch(() => null);
    if (!items) {
      setProblem("运营商场站读取失败");
      return;
    }
    if (!Array.isArray(loaded)) setOpen((old) => ({ ...old, [node.id]: items }));
    if (checked) add(items);
    else {
      const drop = new Set(items.map((t) => t.id));
      onChange(selected.filter((t) => !drop.has(t.id)));
    }
  }
  return (
    <div className="plan-tree" aria-busy={loading}>
      <div className="plan-tree-picker">
        <form
          className="plan-tree-search"
          onSubmit={(event) => {
            event.preventDefault();
            setQuery(input.trim());
          }}
        >
          <input
            aria-label="检索任务站点"
            placeholder="输入运营商或场站名称"
            value={input}
            maxLength={150}
            disabled={disabled}
            onChange={(e) => setInput(e.target.value)}
          />
          <button type="submit" className="outline" disabled={disabled || loading}>
            检索
          </button>
        </form>
        <ul className="plan-tree-nodes" role="tree" aria-label="运营商场站">
          {operators.map((node) => {
            const loaded = open[node.id];
            const ids = Array.isArray(loaded) ? loaded.map((t) => t.id) : null;
            const count = ids
              ? ids.filter((id) => chosen.has(id)).length
              : selected.filter((t) => t.operatorId === node.id).length;
            const all = count > 0 && count >= (ids?.length ?? node.stations);
            return (
              <li key={node.id} role="treeitem" aria-expanded={Boolean(loaded)} aria-selected={all}>
                <div className="plan-tree-row">
                  <button
                    type="button"
                    className="plan-tree-toggle"
                    aria-label={`${loaded ? "收起" : "展开"} ${node.name}`}
                    disabled={disabled}
                    onClick={() => void expand(node)}
                  >
                    {loaded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                  </button>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={`选择运营商 ${node.name}`}
                      checked={all}
                      ref={(el) => {
                        if (el) el.indeterminate = count > 0 && !all;
                      }}
                      disabled={disabled}
                      onChange={(e) => void toggleOperator(node, e.target.checked)}
                    />
                    <span>{node.name}</span>
                    <small>{node.stations} 个场站</small>
                  </label>
                </div>
                {loaded === "loading" && <p className="plan-tree-note">正在读取场站…</p>}
                {Array.isArray(loaded) && (
                  <ul role="group">
                    {loaded.map((item) => (
                      <li key={item.id} role="treeitem" aria-selected={chosen.has(item.id)}>
                        <label>
                          <input
                            type="checkbox"
                            aria-label={`选择 ${item.name}（场站${item.id}）`}
                            checked={chosen.has(item.id)}
                            disabled={disabled}
                            onChange={(e) =>
                              e.target.checked
                                ? add([item])
                                : onChange(selected.filter((t) => t.id !== item.id))
                            }
                          />
                          <span>{item.name}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
          {!operators.length && !loading && (
            <li className="plan-tree-note">{query ? "没有匹配的运营商或场站" : "暂无可下发的场站"}</li>
          )}
        </ul>
      </div>
      <section className="plan-tree-chosen" aria-label="已选任务站点">
        <header>
          <b>已选 {selected.length} 个场站</b>
          {selected.length > 0 && (
            <button
              type="button"
              className="link-cell"
              disabled={disabled}
              onClick={() => onChange([])}
            >
              清空
            </button>
          )}
        </header>
        {selected.length ? (
          <ul>
            {selected.map((t) => (
              <li key={t.id}>
                <span>
                  {t.name}
                  <small>{t.operatorName}</small>
                </span>
                <button
                  type="button"
                  aria-label={`移除 ${t.name}`}
                  disabled={disabled}
                  onClick={() => onChange(selected.filter((x) => x.id !== t.id))}
                >
                  <X aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="plan-tree-note">在左侧勾选运营商或场站</p>
        )}
      </section>
      {problem && (
        <p className="error plan-tree-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

/**
 * Prototype 3LqHbqAob (巡检计划创建): 返回 / 保存草稿 / 提交 over 任务名称, 任务站点 and
 * 巡检要求. A draft is created on its first save; 提交 saves and issues one task per station.
 */
export function InspectionTaskForm({
  csrf,
  planId,
  parentBusy,
  onBack,
  onDirty,
  onBusy,
  onPublished,
  onSaved,
}: {
  csrf: string;
  planId: number | null;
  parentBusy: boolean;
  onBack: () => void;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  onPublished: (count: number) => void;
  onSaved: () => void;
}) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [document, setDocument] = useState<Plan["rich_document"]>(null);
  const [targets, setTargets] = useState<Target[]>([]);
  const [due, setDue] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(planId != null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editorKey, setEditorKey] = useState(0);
  const key = useRef<string | null>(null);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => onBusy(busy), [busy, onBusy]);
  useEffect(() => () => onDirty(false), [onDirty]);
  function fill(row: Plan) {
    setPlan(row);
    setTitle(row.title);
    setDescription(row.description);
    setDocument(row.rich_document);
    setTargets(
      row.targets.map((t) => ({
        id: t.station_id,
        name: t.station_name ?? `不可访问的场站（${t.station_id}）`,
        operatorId: t.operator_id ?? null,
        operatorName: t.operator_name ?? "—",
      })),
    );
    setDue(localInput(row.due_at));
    setEditorKey((n) => n + 1);
    setDirty(false);
  }
  useEffect(() => {
    if (planId == null) return;
    const controller = new AbortController();
    typedApi
      .GET("/api/v1/inspection-plans/{plan_id}", {
        params: { path: { plan_id: planId } },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "草稿读取失败"));
        fill(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "草稿读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [planId]);
  const edit = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    setDirty(true);
    setNotice("");
  };
  async function save(): Promise<Plan> {
    let current = plan;
    if (!current) {
      key.current ??= requestKey();
      const created = await typedApi.POST("/api/v1/inspection-plans", {
        headers: { "x-csrf-token": csrf },
        body: { request_key: key.current },
      });
      if (!created.data) throw new Error(apiError(created.error, "草稿创建失败"));
      current = created.data;
      setPlan(current);
    }
    if (current.status !== "draft") return current;
    const deadline = due ? new Date(due) : null;
    const saved = await typedApi.PUT("/api/v1/inspection-plans/{plan_id}", {
      headers: { "x-csrf-token": csrf },
      params: { path: { plan_id: current.id } },
      body: {
        version: current.version,
        title,
        description,
        rich_document: description.trim() ? document : null,
        station_ids: targets.map((t) => t.id),
        due_at: deadline ? deadline.toISOString() : null,
      },
    });
    if (!saved.data) throw new Error(apiError(saved.error, "草稿保存失败"));
    setPlan(saved.data);
    setDirty(false);
    return saved.data;
  }
  async function run(work: () => Promise<void>) {
    if (busy || parentBusy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  const missing = [
    !title.trim() && "任务名称",
    !targets.length && "任务站点",
    !description.trim() && "巡检要求",
  ].filter(Boolean);
  const disabled = busy || parentBusy || loading;
  return (
    <section className="panel inspection-task-form task-form" aria-label="新增巡检任务">
      <div className="panel-title">
        <h2>{planId != null ? "编辑巡检任务草稿" : "新增巡检任务"}</h2>
        <div className="action-row view-heading-actions">
          <button type="button" className="outline" disabled={busy} onClick={onBack}>
            返回
          </button>
          <button
            type="button"
            className="outline"
            disabled={disabled || plan?.status === "published"}
            onClick={() =>
              run(async () => {
                await save();
                setNotice("草稿已保存，可在任务列表的「草稿」中继续编辑");
                onSaved();
              })
            }
          >
            保存草稿
          </button>
          <button
            type="button"
            className="primary"
            disabled={disabled}
            onClick={() =>
              run(async () => {
                if (missing.length) throw new Error(`请填写${missing.join("、")}`);
                const ready = dirty || !plan || plan.status !== "draft" ? await save() : plan;
                const version = ready.status === "published" ? ready.version - 1 : ready.version;
                const { data, error } = await typedApi.POST(
                  "/api/v1/inspection-plans/{plan_id}/publish",
                  {
                    headers: { "x-csrf-token": csrf },
                    params: { path: { plan_id: ready.id } },
                    body: { version },
                  },
                );
                if (!data) throw new Error(apiError(error, "巡检任务下发失败"));
                setPlan(data);
                setDirty(false);
                onPublished(data.published_count);
              })
            }
          >
            {busy ? "正在处理…" : "提交"}
          </button>
        </div>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {loading ? (
        <p className="empty" role="status">
          正在读取草稿…
        </p>
      ) : (
        <div className="task-form-body">
          <h3>任务信息</h3>
          <div className="task-form-grid">
            <label className="task-form-field">
              <span className="required">任务名称</span>
              <input
                aria-label="巡检任务名称"
                placeholder="请输入"
                value={title}
                maxLength={150}
                disabled={disabled}
                onChange={(e) => edit(setTitle)(e.target.value)}
              />
            </label>
            <div className="task-form-field">
              <span className="required">任务站点</span>
              <div>
                <TargetTree selected={targets} disabled={disabled} onChange={edit(setTargets)} />
                <p className="field-hint">多选会批量生成多条推送记录，每个场站一条巡检任务。</p>
              </div>
            </div>
            <div className="task-form-field">
              <span className="required">巡检要求</span>
              <RichEditor
                key={`requirement-${editorKey}`}
                label="巡检任务要求"
                document={document}
                body={description}
                articleId={null}
                images={[]}
                imageHelp="巡检要求支持文字、列表和表格，不嵌入图片；正文最多 4000 字。"
                disabled={disabled}
                onChange={(value, plain) => {
                  setDocument(value);
                  setDescription(plain);
                  setDirty(true);
                  setNotice("");
                }}
              />
            </div>
            <label className="task-form-field">
              <span>执行期限</span>
              <span className="task-form-inline">
                <input
                  type="datetime-local"
                  aria-label="巡检任务期限"
                  value={due}
                  disabled={disabled}
                  onChange={(e) => edit(setDue)(e.target.value)}
                />
                <small className="muted">选填；不设置期限的任务不计为逾期。</small>
              </span>
            </label>
          </div>
        </div>
      )}
    </section>
  );
}

/** Unsubmitted drafts sit above the task list; only drafts can be deleted (prototype oAnay0R-u). */
export function InspectionDrafts({
  csrf,
  revision,
  disabled,
  onEdit,
  onChanged,
}: {
  csrf: string;
  revision: number;
  disabled: boolean;
  onEdit: (id: number) => void;
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<Draft[]>([]);
  const [total, setTotal] = useState(0);
  const [removing, setRemoving] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = usePageRefresh();
  useEffect(() => {
    const controller = new AbortController();
    typedApi
      .GET("/api/v1/inspection-plans", {
        params: { query: { status: "draft", page: 1, page_size: 20 } },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "草稿读取失败"));
        setRows(data.items);
        setTotal(data.total);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "草稿读取失败");
      });
    return () => controller.abort();
  }, [revision, refresh]);
  if (!total && !error) return null;
  return (
    <details className="inspection-drafts" open>
      <summary>草稿（{total}）</summary>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <ul aria-label="巡检任务草稿">
        {rows.map((row) => (
          <li key={row.id}>
            <span className="draft-title">{row.title.trim() || "未命名草稿"}</span>
            <small>
              {row.target_count} 个场站 · 最近保存 {stamp(row.updated_at)}
            </small>
            <span className="row-links">
              <button
                type="button"
                className="link-cell"
                aria-label={`编辑草稿 ${row.title.trim() || `PLAN-${row.id}`}`}
                disabled={disabled}
                onClick={() => onEdit(row.id)}
              >
                编辑
              </button>
              <button
                type="button"
                className="link-cell danger"
                aria-label={`删除草稿 ${row.title.trim() || `PLAN-${row.id}`}`}
                disabled={disabled || busy}
                onClick={() => setRemoving(row)}
              >
                删除
              </button>
            </span>
          </li>
        ))}
      </ul>
      {total > rows.length && <p className="muted">仅显示最近 {rows.length} 份草稿</p>}
      {removing && (
        <ConfirmDialog
          title="删除草稿"
          message={`删除后草稿「${removing.title.trim() || "未命名草稿"}」不可恢复，是否继续？`}
          busy={busy}
          confirmLabel="确认删除"
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            setBusy(true);
            setError("");
            try {
              const { data, error } = await typedApi.DELETE("/api/v1/inspection-plans/{plan_id}", {
                headers: { "x-csrf-token": csrf },
                params: { path: { plan_id: removing.id }, query: { version: removing.version } },
              });
              if (!data) throw new Error(apiError(error, "草稿删除失败"));
              setRemoving(null);
              onChanged();
            } catch (e) {
              setError(e instanceof Error ? e.message : "草稿删除失败");
              setRemoving(null);
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
    </details>
  );
}
