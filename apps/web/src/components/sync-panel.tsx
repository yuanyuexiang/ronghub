"use client";
import { emptyPull, pullMode, queryStart } from "../lib/station-pull";
import { FullPullButton } from "./station-sync-action";
import { requestKey } from "../lib/request-key";
import { usePageRefresh } from "./page-refresh";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability } from "./permissions";
import { useEffect, useState, useRef } from "react";
import { ConfirmDialog } from "./list-kit";
type Task = ApiSchemas["SyncTaskItem"];
const statuses: Record<string, string> = {
  pending: "等待执行",
  running: "执行中",
  retry: "等待重试",
  failed: "执行失败",
  succeeded: "同步完成",
};
const countLabels: Record<string, string> = {
  stations: "场站",
  stations_created: "新增场站",
  stations_updated: "更新场站",
  equipment: "设备",
  connectors: "枪口",
  orders: "订单",
  changed: "新增或更新",
  hourly_energy: "分时电量",
  faults: "故障记录",
  runtime_intervals: "运行时段",
  subsidy_device_days: "设备日数据",
  excluded: "授权范围外",
  invalid: "格式待核对",
};
export function SyncPanel({
  csrf,
  onOpenInterfaces,
  onOpenPush,
  onOpenPushRecords,
}: {
  csrf: string;
  onOpenInterfaces: () => void;
  onOpenPush: () => void;
  onOpenPushRecords: () => void;
}) {
  const canWrite = useCapability("sync.write");
  const [ending, setEnding] = useState(false);
  const [tasks, setTasks] = useState<Task[]>([]),
    [options, setOptions] = useState<ApiSchemas["SyncOperatorChoices"] | null>(
      null,
    ),
    [preferredSource, setPreferredSource] = useState<string | null>(null),
    [oid, setOid] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const customerSources = options?.customer_sources ?? {};
  const customerSource = options?.customer_source;
  const customerInterface = options?.customer_interface;
  const source =
    (preferredSource && preferredSource in customerSources) ||
    (preferredSource === "demo" && options?.demo_enabled)
      ? preferredSource
      : (customerSource ?? (options?.demo_enabled ? "demo" : null));
  const operators =
    options?.items.filter((operator) =>
      source === "demo"
        ? !options.demo_excluded_operator_ids.includes(operator.id)
        : source !== null && operator.id === customerSources[source],
    ) ?? [];
  const selectedOperator =
    operators.find((operator) => String(operator.id) === oid)?.id ??
    operators[0]?.id;
  const loadSequence = useRef(0);
  const [pending, setPending] = useState<ApiSchemas["SyncInput"] | null>(null);
  const pendingRef = useRef<ApiSchemas["SyncInput"] | null>(null);
  const inFlight = useRef(false);
  function remember(value: ApiSchemas["SyncInput"] | null) {
    pendingRef.current = value;
    setPending(value);
  }
  async function load() {
    const sequence = ++loadSequence.current;
    try {
      const result = await typedApi.GET("/api/v1/sync/tasks", {
        cache: "no-store",
      });
      if (!result.data)
        throw new Error(apiError(result.error, "同步任务加载失败"));
      if (sequence === loadSequence.current) setTasks(result.data.items);
    } catch (e) {
      if (sequence === loadSequence.current)
        setError(e instanceof Error ? e.message : "请求失败");
    }
  }
  const pageRefreshRevision = usePageRefresh();
  useEffect(() => {
    let active = true;
    typedApi
      .GET("/api/v1/sync/operators", { cache: "no-store" })
      .then((result) => {
        if (!result.data)
          throw new Error(apiError(result.error, "运营商加载失败"));
        if (active) setOptions(result.data);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    load();
    const timer = setInterval(load, 5000);
    return () => {
      active = false;
      ++loadSequence.current;
      clearInterval(timer);
    };
  }, [pageRefreshRevision]);
  async function submit(forceFull = false) {
    if (
      inFlight.current ||
      (!pendingRef.current && (!source || !selectedOperator))
    )
      return;
    inFlight.current = true;
    let received = false;
    setBusy(true);
    setError("");
    try {
      const retry = pendingRef.current !== null;
      const body = pendingRef.current || {
        operator_id: Number(selectedOperator),
        request_key: requestKey(),
        force_full: forceFull,
        source: source ?? "demo",
      };
      remember(body);
      const result = await typedApi.POST("/api/v1/sync/tasks", {
        headers: { "x-csrf-token": csrf },
        body,
      });
      received = true;
      if (!result.data) {
        if (
          !retry &&
          result.response.status >= 400 &&
          result.response.status < 500
        )
          remember(null);
        throw new Error(
          apiError(result.error, "提交结果未确认，请按原编号重试或查询任务"),
        );
      }
      remember(null);
      await load();
    } catch (reason) {
      setError(
        received && reason instanceof Error
          ? reason.message
          : "未收到提交回执，请使用原编号重试或查询任务。",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  async function lookup() {
    if (!pendingRef.current || inFlight.current) return;
    const request = pendingRef.current;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await typedApi.GET("/api/v1/sync/tasks", {
        cache: "no-store",
        params: { query: { request_key: request.request_key } },
      });
      if (!result.data)
        throw new Error(apiError(result.error, "原编号查询失败"));
      const found = result.data.items.find(
        (task) =>
          task.source === (request.source ?? "demo") &&
          task.operator_id === request.operator_id,
      );
      if (!found)
        throw new Error(
          "暂未查到匹配任务，可继续使用原编号重试；请勿重复发起。",
        );
      remember(null);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "原编号查询失败");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="panel">
      {ending && (
        <ConfirmDialog
          title="结束本次重试"
          message="原任务可能已创建，结束重试不会撤销任务。继续？"
          onCancel={() => setEnding(false)}
          onConfirm={() => {
            setEnding(false);
            remember(null);
            setError("");
          }}
        />
      )}
      <div className="panel-title">
        <div>
          <h2>数据同步任务</h2>
          <p>
            {options && !source
              ? "当前环境尚未配置可用数据源"
              : "后台执行，每 5 秒更新任务状态"}
          </p>
        </div>
        <div className="search">
          <button
            type="button"
            className="outline"
            disabled={busy || !!pending}
            onClick={onOpenInterfaces}
          >
            接口接入记录
          </button>
          <button type="button" className="outline" disabled={busy || !!pending} onClick={onOpenPush}>
            推送接入记录
          </button>
          <button type="button" className="outline" disabled={busy || !!pending} onClick={onOpenPushRecords}>
            推送记录
          </button>
          {canWrite && (source || pending) && (
            <>
              {Object.keys(customerSources).length +
                Number(options?.demo_enabled ?? false) >
                1 && (
                <select
                  aria-label="同步数据源"
                  disabled={busy || !!pending}
                  value={source ?? ""}
                  onChange={(e) => setPreferredSource(e.target.value)}
                >
                  {options?.demo_enabled && (
                    <option value="demo">模拟数据</option>
                  )}
                  {Object.entries(customerSources).map(
                    ([sourceId, operatorId]) => (
                      <option key={sourceId} value={sourceId}>
                        {Object.keys(customerSources).length === 1
                          ? "客户接口"
                          : (options?.items.find(
                              (operator) => operator.id === operatorId,
                            )?.name ?? "客户接口")}
                      </option>
                    ),
                  )}
                </select>
              )}
              <select
                aria-label="同步运营商"
                disabled={busy || !!pending}
                value={selectedOperator ?? ""}
                onChange={(e) => setOid(e.target.value)}
              >
                {operators.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
              <button
                disabled={busy || (!pending && !selectedOperator)}
                onClick={() => void submit()}
              >
                {busy
                  ? "正在提交…"
                  : pending
                    ? "按原编号重试同步"
                    : source === "demo"
                      ? "发起模拟同步"
                      : "同步客户场站"}
              </button>
              {source && source !== "demo" && !pending && (
                <FullPullButton
                  operator={operators.find((o) => o.id === selectedOperator)?.name}
                  disabled={busy || !selectedOperator}
                  onConfirm={() => void submit(true)}
                />
              )}
            </>
          )}
          <button onClick={load}>刷新</button>
        </div>
      </div>
      {customerInterface && (
        <section
          className="sync-request-receipt sync-interface"
          aria-labelledby="sync-interface-title"
        >
          <h3 id="sync-interface-title">客户接口配置</h3>
          <dl>
            <div>
              <dt>本平台运营商</dt>
              <dd>{customerInterface.operator_name}</dd>
            </div>
            <div>
              <dt>调用方编号</dt>
              <dd>{customerInterface.client_operator_id}</dd>
            </div>
            <div>
              <dt>上游数据归属编号</dt>
              <dd>{customerInterface.upstream_operator_id}</dd>
            </div>
            <div>
              <dt>服务地址（主机）</dt>
              <dd>{customerInterface.service_origin}</dd>
            </div>
            <div>
              <dt>同步区县</dt>
              <dd>{customerInterface.authorized_districts.join("、")}</dd>
            </div>
          </dl>
        </section>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {pending && (
        <aside className="sync-request-receipt" aria-label="同步请求回执">
          <p>
            本次请求编号：<code>{pending.request_key}</code> · 运营商 #
            {pending.operator_id}{pending.force_full && " · 全量拉取"}。结果未确认时使用原编号重试或查询。
          </p>
          <div className="action-row">
            <button className="outline" disabled={busy} onClick={lookup}>
              查询原编号任务
            </button>
            <button
              className="outline"
              disabled={busy}
              onClick={() => setEnding(true)}
            >
              结束本次重试
            </button>
          </div>
        </aside>
      )}
      <div
        className="table-wrap table-list-end"
        role="region"
        aria-label="同步任务列表"
        tabIndex={0}
      >
        <table className="compact-list-table">
          <thead>
            <tr>
              {[
                "任务编号",
                "来源 / 请求编号",
                "运营商ID",
                "状态",
                "尝试次数",
                "处理结果 / 错误",
                "任务时间",
              ].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tasks.map((t) => (
              <tr key={t.id}>
                <td className="record-list-key">SYNC-{t.id}{t.purpose === "orders" && <><br /><small>订单补拉 {t.query_day}</small></>}</td>
                <td>
                  {t.source === "demo" ? "模拟数据" : t.source}
                  <br />
                  <small>{t.request_key}</small>
                  {t.pull_mode && <div>{pullMode(t)} · {t.query_since ? "起始（北京）" : ""}{queryStart(t)}</div>}
                </td>
                <td>{t.operator_id}</td>
                <td>
                  <em className={t.status === "succeeded" ? "green" : "amber"}>
                    {t.status === "succeeded" && (t.result?.invalid ?? 0) > 0
                      ? "已完成，有待核对"
                      : statuses[t.status] || t.status}
                  </em>
                </td>
                <td>{t.attempts}</td>
                <td className="sync-result">
                  {t.error ||
                    (t.pull_mode && t.status === "succeeded" && emptyPull(t)) ||
                    Object.entries(t.result ?? {})
                      .map(([k, v]) => `${countLabels[k] || k}：${v}`)
                      .join(" / ") ||
                    (["pending", "running", "retry"].includes(t.status)
                      ? "等待后台处理"
                      : "结果未留存")}
                  {t.ledger_stations != null && <div>台账共 {t.ledger_stations} 座场站</div>}
                </td>
                <td>
                  {new Date(t.created_at).toLocaleString("zh-CN")}
                  {t.completed_at && (
                    <>
                      <br />
                      <small>
                        完成 {new Date(t.completed_at).toLocaleString("zh-CN")}
                      </small>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!tasks.length && <p className="empty">尚未发起同步任务</p>}
      </div>
    </section>
  );
}
