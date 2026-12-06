"use client";

import { useEffect, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { RichEditor } from "./rich-editor";
import type { RichDocument } from "./rich-document";

type Detail = ApiSchemas["HazardDetail"];
type Operator = ApiSchemas["HazardOperator"];
type Candidate = ApiSchemas["HazardCandidate"];

/**
 * Prototype uXPpap2YI (督办登记): 返回 / 提交 over *隐患名称, *目标运营商, *隐患站点,
 * *隐患分级 (重大 / 一般), *整改期限 and *隐患说明.
 */
export function HazardCreate({
  csrf,
  parentBusy,
  onBack,
  onDirty,
  onCreated,
}: {
  csrf: string;
  parentBusy: boolean;
  onBack: () => void;
  onDirty: (dirty: boolean) => void;
  onCreated: (detail: Detail) => void;
}) {
  const [title, setTitle] = useState("");
  const [operatorId, setOperatorId] = useState("");
  const [stationId, setStationId] = useState("");
  const [severity, setSeverity] = useState<"normal" | "major">("normal");
  const [due, setDue] = useState("");
  const [description, setDescription] = useState("");
  const [document, setDocument] = useState<RichDocument | null>(null);
  const [operators, setOperators] = useState<Operator[]>([]);
  const [stations, setStations] = useState<Candidate[]>([]);
  const [stationTotal, setStationTotal] = useState(0);
  const [filterDraft, setFilterDraft] = useState("");
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dirty = Boolean(
    title.trim() || operatorId || stationId || due || description.trim() || severity === "major",
  );
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  useEffect(() => {
    const controller = new AbortController();
    typedApi
      .GET("/api/v1/hazards/operators", { cache: "no-store", signal: controller.signal })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "运营商读取失败"));
        setOperators(data.items);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "运营商读取失败");
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    setStations([]);
    setStationTotal(0);
    if (!operatorId) return;
    const controller = new AbortController();
    typedApi
      .GET("/api/v1/hazards/stations", {
        params: { query: { operator_id: Number(operatorId), q: filter, page: 1, page_size: 100 } },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "场站读取失败"));
        setStations(data.items);
        setStationTotal(data.total);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "场站读取失败");
      });
    return () => controller.abort();
  }, [operatorId, filter]);
  const operatorCount = operators.find((item) => String(item.id) === operatorId)?.stations ?? 0;
  const disabled = busy || parentBusy;
  async function submit() {
    const missing = [
      !title.trim() && "隐患名称",
      !operatorId && "目标运营商",
      !stationId && "隐患站点",
      !due && "整改期限",
      !description.trim() && "隐患说明",
    ].filter(Boolean);
    if (missing.length) {
      setError(`请填写${missing.join("、")}`);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { data, error } = await typedApi.POST("/api/v1/hazards", {
        headers: { "x-csrf-token": csrf },
        body: {
          station_id: Number(stationId),
          operator_id: Number(operatorId),
          title,
          description,
          rich_document: document,
          severity,
          due_at: new Date(due).toISOString(),
        },
      });
      if (!data) throw new Error(apiError(error, "隐患登记失败"));
      onDirty(false);
      onCreated(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "隐患登记失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel hazard-create task-form" aria-label="登记新隐患">
      <div className="panel-title">
        <h2>新增隐患督办</h2>
        <div className="action-row view-heading-actions">
          <button
            type="button"
            className="outline"
            aria-label="返回督办列表"
            disabled={busy}
            onClick={onBack}
          >
            返回
          </button>
          <button type="button" className="primary" disabled={disabled} onClick={() => void submit()}>
            {busy ? "正在提交…" : "提交"}
          </button>
        </div>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="task-form-body">
        <h3>隐患信息</h3>
        <div className="task-form-grid">
          <label className="task-form-field">
            <span className="required">隐患名称</span>
            <input
              aria-label="督办隐患名称"
              placeholder="请输入"
              value={title}
              maxLength={150}
              disabled={disabled}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="task-form-field">
            <span className="required">目标运营商</span>
            <select
              aria-label="督办目标运营商"
              value={operatorId}
              disabled={disabled}
              onChange={(e) => {
                setOperatorId(e.target.value);
                setStationId("");
                setFilter("");
                setFilterDraft("");
              }}
            >
              <option value="">请选择目标运营商</option>
              {operators.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}（{item.stations} 个场站）
                </option>
              ))}
            </select>
          </label>
          <div className="task-form-field">
            <span className="required">隐患站点</span>
            <div className="task-form-inline">
              <select
                aria-label="督办隐患站点"
                value={stationId}
                disabled={disabled || !operatorId}
                onChange={(e) => setStationId(e.target.value)}
              >
                <option value="">{operatorId ? "请选择隐患站点" : "请先选择目标运营商"}</option>
                {stations.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {item.district}
                  </option>
                ))}
              </select>
              {(operatorCount > 100 || filter) && (
                <form
                  className="task-form-inline"
                  onSubmit={(event) => {
                    event.preventDefault();
                    setStationId("");
                    setFilter(filterDraft.trim());
                  }}
                >
                  <input
                    aria-label="督办站点筛选"
                    placeholder="输入场站名称筛选"
                    value={filterDraft}
                    maxLength={150}
                    disabled={disabled}
                    onChange={(e) => setFilterDraft(e.target.value)}
                  />
                  <button type="submit" className="outline" disabled={disabled}>
                    筛选
                  </button>
                </form>
              )}
              {stationTotal > stations.length && (
                <small className="muted">共 {stationTotal} 个场站，请输入名称缩小范围</small>
              )}
            </div>
          </div>
          <div className="task-form-field" role="radiogroup" aria-label="隐患分级">
            <span className="required">隐患分级</span>
            <span className="task-form-inline">
              <label>
                <input
                  type="radio"
                  name="hazard-severity"
                  disabled={disabled}
                  checked={severity === "major"}
                  onChange={() => setSeverity("major")}
                />
                重大
              </label>
              <label>
                <input
                  type="radio"
                  name="hazard-severity"
                  disabled={disabled}
                  checked={severity === "normal"}
                  onChange={() => setSeverity("normal")}
                />
                一般
              </label>
              <small className="muted">重大隐患按挂牌督办跟踪。</small>
            </span>
          </div>
          <label className="task-form-field">
            <span className="required">整改期限</span>
            <span className="task-form-inline">
              <input
                type="datetime-local"
                aria-label="督办整改期限"
                value={due}
                disabled={disabled}
                onChange={(e) => setDue(e.target.value)}
              />
            </span>
          </label>
          <div className="task-form-field">
            <span className="required">隐患说明</span>
            <RichEditor
              label="督办隐患说明"
              document={document}
              body={description}
              articleId={null}
              images={[]}
              imageHelp="隐患说明支持文字、列表和表格；正文最多 4000 字。"
              disabled={disabled}
              onChange={(value, plain) => {
                setDocument(value);
                setDescription(plain);
              }}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
