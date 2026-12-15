"use client";
import { requestKey } from "../lib/request-key";
import { FilePicker } from "./ui/file-picker";

import { useEffect, useRef, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
import { Pager } from "./list-kit";

type Station = ApiSchemas["SubsidyAnnualStation"];
type Input = ApiSchemas["SubsidyAnnualInput"];
type Result = ApiSchemas["SubsidyAnnualResult"];
type Intent = { payload: Input; files: File[]; stations: Station[] };

export function SubsidyAnnual({
  csrf,
  policies,
  canSubmit,
  canMaterials,
  parentBusy,
  onBusy,
  onDirty,
  onCreated,
  onReturn,
}: {
  csrf: string;
  policies: ApiSchemas["SubsidyPolicyResponse"][];
  canSubmit: boolean;
  canMaterials: boolean;
  parentBusy: boolean;
  onBusy: (value: boolean) => void;
  onDirty: (value: boolean) => void;
  onCreated: () => void;
  onReturn: () => void;
}) {
  const revision = usePageRefresh();
  const [q, setQ] = useState(""),
    [district, setDistrict] = useState("");
  const [query, setQuery] = useState({ q: "", district: "", page: 1 });
  const [listing, setListing] = useState<
    ApiSchemas["SubsidyAnnualStations"] | null
  >(null);
  const [year, setYear] = useState<number | null>(null),
    [policyId, setPolicyId] = useState("");
  const [selection, setSelection] = useState<Record<number, Station>>({});
  const [note, setNote] = useState(""),
    [files, setFiles] = useState<File[]>([]);
  const [intent, setIntent] = useState<Intent | null>(null),
    [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(true),
    [sending, setSending] = useState(false);
  const [error, setError] = useState(""),
    [readError, setReadError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null),
    inFlight = useRef(false);
  const locked = parentBusy || sending || !!intent;
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setReadError("");
    typedApi
      .GET("/api/v1/subsidy/annual-stations", {
        signal: controller.signal,
        cache: "no-store",
        // With a year chosen, stations whose ended days of that year are all claimed are marked.
        params: { query: { ...query, page_size: 10, application_year: year ?? undefined } },
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "年度场站读取失败"));
        if (query.page > Math.max(1, Math.ceil(data.total / 10))) {
          setQuery((previous) => ({
            ...previous,
            page: Math.max(1, Math.ceil(data.total / 10)),
          }));
          return;
        }
        setListing(data);
        setYear((previous) => previous ?? data.default_year);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setReadError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [query, revision, year]);
  useEffect(() => {
    onBusy(!!intent || sending);
  }, [intent, sending, onBusy]);
  const selected = Object.values(selection);
  const dirty = Boolean(selected.length || files.length || note.trim());
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  const available = policies.filter(
    (policy) =>
      policy.claim_supported &&
      policy.enabled &&
      policy.is_demo &&
      year !== null &&
      policy.effective_from <= `${year}-01-01` &&
      policy.effective_to >= `${year}-12-31`,
  );
  const effectivePolicy =
    available.find((p) => String(p.id) === policyId) ?? available[0];
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  function prepare(mode: "draft" | "submit") {
    if (locked || !year || !effectivePolicy || !selected.length) return;
    setError("");
    if (
      files.length > 10 ||
      totalBytes > 20 * 1024 * 1024 ||
      totalBytes * selected.length > 100 * 1024 * 1024
    ) {
      setError("材料最多10份、每站总量20MiB，按场站复制后的整批材料最多100MiB");
      return;
    }
    setResult(null);
    setIntent({
      payload: {
        request_key: requestKey(),
        application_year: year,
        policy_id: effectivePolicy.id,
        station_ids: selected.map((station) => station.id),
        application_note: note,
        mode,
      },
      files: [...files],
      stations: selected,
    });
  }
  async function send() {
    if (!intent || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError("");
    const form = new FormData();
    form.set("payload", JSON.stringify(intent.payload));
    for (const file of intent.files) form.append("files", file);
    try {
      const response = await typedApi.POST("/api/v1/subsidy/annual-batches", {
        headers: { "x-csrf-token": csrf },
        body: { payload: JSON.stringify(intent.payload) },
        bodySerializer: () => form,
      });
      if (!response.data)
        throw new Error(
          apiError(
            response.error,
            "整批申请未确认成功，请保留本确认清单重试或核对记录",
          ),
        );
      setResult(response.data);
      setIntent(null);
      setSelection({});
      setNote("");
      setFiles([]);
      if (fileInput.current) fileInput.current.value = "";
      onCreated();
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "请求未确认，请用同一清单重试",
      );
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }
  const pageItems = listing?.items ?? [];
  const addable = pageItems.filter((station) => station.selectable && !selection[station.id]);
  const pageAllSelected =
    pageItems.some((station) => station.selectable) &&
    pageItems.every((station) => !station.selectable || !!selection[station.id]);
  function add(stations: Station[]) {
    setSelection((previous) => {
      const next = { ...previous };
      for (const station of stations) {
        if (Object.keys(next).length >= 20) break;
        next[station.id] = station;
      }
      return next;
    });
  }
  return (
    <section className="panel annual-subsidy" aria-label="年度多场站申报">
      <div className="panel-title">
        <div>
          <h2>新增补贴申请</h2>
          <p>按已选场站逐站生成申请，全部成功或全部回滚</p>
        </div>
        <div className="action-row view-heading-actions">
          <button
            type="button"
            className="outline"
            aria-label="返回补贴申请管理"
            disabled={locked}
            onClick={onReturn}
          >
            返回
          </button>
          <button
            type="button"
            className="outline"
            aria-label="暂存年度草稿"
            disabled={locked || !selected.length || !effectivePolicy}
            onClick={() => prepare("draft")}
          >
            暂存草稿
          </button>
          {canSubmit && (
            <button
              type="button"
              className="primary"
              aria-label="提交年度申请"
              disabled={
                locked ||
                !selected.length ||
                !effectivePolicy ||
                !note.trim() ||
                !files.length ||
                !canMaterials
              }
              onClick={() => prepare("submit")}
            >
              提交
            </button>
          )}
        </div>
      </div>
      <div className="annual-body">
        {intent && (
          <div className="annual-confirm" role="region" aria-label="年度申报确认">
            <h3>
              确认{intent.payload.application_year}年度 · {intent.stations.length}
              座场站
            </h3>
            <p>{intent.stations.map((station) => station.name).join("、")}</p>
            <p>
              {intent.payload.mode === "submit" ? "创建并提交审核" : "仅保存草稿"} · 共
              {intent.files.length}份ZIP
            </p>
            <p className="muted">
              每站生成独立申请；某站失败则整批回滚。网络中断后可用本清单重试，不会重复创建。
            </p>
            <div className="action-row">
              <button
                type="button"
                className="outline"
                disabled={sending}
                onClick={() => {
                  setIntent(null);
                  setError("");
                }}
              >
                返回修改年度清单
              </button>
              <button type="button" className="primary" disabled={sending} onClick={send}>
                {sending ? "正在整批办理…" : "确认办理年度申请"}
              </button>
            </div>
          </div>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {result && (
          <div className="annual-confirm" role="status">
            <h3>年度申请已{result.replayed ? "核对原回执" : "成功生成"}</h3>
            <p>
              批次 #{result.receipt.batch_id} · {result.receipt.application_year}年度 · 共
              {result.receipt.items.length}条：
              {result.receipt.items.map((claim) => `SUB-${claim.id}`).join("、")}
            </p>
            <p className="muted">以上为创建回执，当前状态及材料请返回补贴申请管理查看。</p>
          </div>
        )}
        <section className="review-block annual-info" aria-label="申请信息">
          <h3>申请信息</h3>
          <div className="annual-fields">
            <label>
              <span>补贴年度</span>
              <span className="annual-field-value">
                <input
                  aria-label="补贴年度"
                  type="number"
                  min={2000}
                  max={listing?.current_year}
                  value={year ?? ""}
                  disabled={locked}
                  onChange={(event) => {
                    setYear(event.target.value ? Number(event.target.value) : null);
                    setPolicyId("");
                  }}
                />
                <small>补贴年度默认上一年度，核算周期为该年 1 月 1 日至 12 月 31 日</small>
              </span>
            </label>
            <label>
              <span>适用政策</span>
              <span className="annual-field-value">
                <select
                  aria-label="年度政策版本"
                  value={effectivePolicy?.id ?? ""}
                  disabled={locked || !available.length}
                  onChange={(event) => setPolicyId(event.target.value)}
                >
                  {!available.length && <option value="">该年度暂无完整有效政策</option>}
                  {available.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} V{p.version}
                    </option>
                  ))}
                </select>
                <small>当前为演示核算；无对应政策或电量时不能创建，不自动补造数据</small>
              </span>
            </label>
            <label>
              <span className="required">申请说明</span>
              <span className="annual-field-value">
                <textarea
                  aria-label="年度申请说明"
                  placeholder="请输入申请说明"
                  maxLength={2000}
                  value={note}
                  disabled={locked}
                  onChange={(event) => setNote(event.target.value)}
                />
              </span>
            </label>
            {canMaterials && (
              <label>
                <span className="required">补贴申报材料</span>
                <span className="annual-field-value">
                  <FilePicker
                    selection={files}
                    ref={fileInput}
                    aria-label="年度ZIP材料"
                    type="file"
                    accept=".zip"
                    multiple
                    disabled={locked}
                    onChange={(event) => setFiles(Array.from(event.target.files ?? []))}
                  />
                  <small>
                    zip 压缩包，最多 10 份、共 20MiB；提交后按场站分别留存，草稿可暂缺
                  </small>
                </span>
              </label>
            )}
          </div>
        </section>
        <section className="review-block annual-selected" aria-label="已选补贴场站">
          <h3>补贴场站</h3>
          <div className="annual-selected-head">
            <strong>已选择 {selected.length} 座场站</strong>
            <small className="muted">最多 20 座</small>
            {!!selected.length && (
              <button
                type="button"
                className="outline"
                aria-label="全部移除年度场站"
                disabled={locked}
                onClick={() => setSelection({})}
              >
                全部移除
              </button>
            )}
          </div>
          {selected.length ? (
            <ul className="annual-chips">
              {selected.map((station) => (
                <li key={station.id}>
                  <span>{station.name}</span>
                  <button
                    type="button"
                    disabled={locked}
                    aria-label={`移除年度场站 ${station.name}`}
                    onClick={() =>
                      setSelection((previous) => {
                        const next = { ...previous };
                        delete next[station.id];
                        return next;
                      })
                    }
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted annual-selected-empty">尚未选择场站，请在下方可选场站中勾选。</p>
          )}
        </section>
        <section className="review-block annual-candidates" aria-label="可选场站">
          <h3>可选场站</h3>
          <form
            className="annual-query"
            onSubmit={(event) => {
              event.preventDefault();
              if (!locked) setQuery({ q, district, page: 1 });
            }}
          >
            <label>
              场站名称
              <input
                aria-label="年度场站名称"
                placeholder="请输入场站名称"
                value={q}
                disabled={locked}
                maxLength={150}
                onChange={(event) => setQ(event.target.value)}
              />
            </label>
            <label>
              区域
              <input
                aria-label="年度场站区域"
                placeholder="请输入站点区域"
                value={district}
                disabled={locked}
                maxLength={80}
                onChange={(event) => setDistrict(event.target.value)}
              />
            </label>
            <div className="action-row">
              <button className="primary" aria-label="查询年度场站" disabled={locked}>
                查询
              </button>
              <button
                className="outline"
                type="button"
                aria-label="重置场站查询"
                disabled={locked}
                onClick={() => {
                  setQ("");
                  setDistrict("");
                  setQuery({ q: "", district: "", page: 1 });
                }}
              >
                重置
              </button>
            </div>
          </form>
          {readError && (
            <p role="alert" className="error">
              {readError}
            </p>
          )}
          {loading && !listing ? (
            <p className="empty">正在读取可选场站…</p>
          ) : (
            !readError && (
              <>
                <div className="table-wrap">
                  <table className="fit-table annual-station-table">
                    <thead>
                      <tr>
                        <th className="check-cell">
                          <input
                            type="checkbox"
                            aria-label="选择本页全部可选场站"
                            checked={pageAllSelected}
                            disabled={locked || !addable.length || selected.length >= 20}
                            onChange={() => add(addable)}
                          />
                        </th>
                        {["场站编码", "场站名称", "终端数量", "总功率（kW）"].map((h, index) => (
                          <th key={h} className={index >= 2 ? "numeric-cell" : undefined}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {pageItems.map((station) => {
                        const chosen = !!selection[station.id];
                        return (
                          <tr
                            key={station.id}
                            className={station.selectable ? undefined : "row-disabled"}
                            title={station.unavailable_reason ?? undefined}
                          >
                            <td className="check-cell">
                              <input
                                type="checkbox"
                                aria-label={`选择年度场站 ${station.name}`}
                                checked={chosen}
                                disabled={
                                  locked ||
                                  !station.selectable ||
                                  chosen ||
                                  selected.length >= 20
                                }
                                onChange={() => add([station])}
                              />
                            </td>
                            <td className="cell-meta">{station.external_id}</td>
                            <td>
                              {station.name}
                              {station.unavailable_reason && (
                                <small className="muted annual-unavailable">
                                  {station.unavailable_reason}
                                </small>
                              )}
                            </td>
                            <td className="numeric-cell">{station.connector_count}</td>
                            <td className="numeric-cell">{station.equipment_power_kw ?? "未知"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {listing?.items.length === 0 && (
                    <p className="empty">暂无符合查询条件的已备案场站</p>
                  )}
                </div>
                <Pager
                  page={query.page}
                  pageSize={10}
                  total={listing?.total ?? 0}
                  busy={locked || loading}
                  onPage={(page) => setQuery({ ...query, page })}
                  prevLabel="年度场站上一页"
                  nextLabel="年度场站下一页"
                />
              </>
            )
          )}
        </section>
      </div>
    </section>
  );
}
