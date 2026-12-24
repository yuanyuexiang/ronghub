"use client";
import { emptyPull, pullMode, pullTime, pullTrigger, queryStart } from "../lib/station-pull";
import { FullPullButton } from "./station-sync-action";
import { requestKey } from "../lib/request-key";
import { usePageRefresh } from "./page-refresh";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability, useGlobalScope } from "./permissions";
import { useEffect, useState, useRef } from "react";
import { ConfirmDialog, RowLink, TableToolbar } from "./list-kit";
import { SyncQuality } from "./sync-quality";
import { SyncReconciliation } from "./sync-reconciliation";
import { StatusTag } from "./ui/status-tag";
type Task = ApiSchemas["SyncTaskItem"];
const purposes = { inventory: "场站同步", status: "枪口状态同步", orders: "订单补拉" };
type Purpose = keyof typeof purposes;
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

function taskResult(task: Task) {
  if (task.error) return task.error;
  if (task.purpose === "status" && task.result?.connectors != null) {
    const { stations, connectors, received, changed, stale, missing, excluded } = task.result;
    return (
      <>
        <div>请求 {stations} 站 · 授权 {connectors} 个枪口</div>
        <div>匹配枪口：{received} · 更新：{changed}</div>
        <div>缺失 {missing} · 过期 {stale}{!!excluded && " · 未授权或未知 " + excluded}</div>
      </>
    );
  }
  return (
    (task.pull_mode && task.status === "succeeded" && emptyPull(task)) ||
    Object.entries(task.result ?? {}).map(([k, v]) => `${countLabels[k] || k}：${v}`).join(" / ") ||
    (["pending", "running", "retry"].includes(task.status) ? "等待后台处理" : "结果未留存")
  );
}

function taskStatus(task: Task) {
  const counts = task.result;
  if (task.status === "succeeded" && (task.difference_count || counts?.invalid ||
      (task.purpose === "status" && (counts?.missing || counts?.stale || counts?.excluded)))) {
    return <StatusTag tone="warning">已完成，有待核对</StatusTag>;
  }
  return (
    <StatusTag tone={task.status === "succeeded" ? "success" : task.status === "failed" ? "danger" : "info"}>
      {statuses[task.status] || task.status}
    </StatusTag>
  );
}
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
  const globalScope = useGlobalScope();
  const canWrite = useCapability("sync.write") && globalScope;
  const canReadOrders = useCapability("orders.read") && globalScope;
  const [ending, setEnding] = useState(false);
  const [purpose, setPurpose] = useState<Purpose | "">("");
  const [selected, setSelected] = useState<Task>();
  const [refresh, setRefresh] = useState(0);
  const [taskError, setTaskError] = useState("");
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
  const operatorName = (id: number) =>
    options?.items.find((operator) => operator.id === id)?.name ?? "运营商 #" + id;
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
        params: { query: { purpose: purpose || undefined } },
      });
      if (!result.data)
        throw new Error(apiError(result.error, "同步任务加载失败"));
      if (sequence === loadSequence.current) {
        setTasks(result.data.items);
        setTaskError("");
      }
    } catch (e) {
      if (sequence === loadSequence.current)
        setTaskError(e instanceof Error ? e.message : "请求失败");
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
    return () => { active = false; };
  }, [pageRefreshRevision]);
  useEffect(() => {
    void load();
    const timer = setInterval(load, 5000);
    return () => {
      ++loadSequence.current;
      clearInterval(timer);
    };
  }, [purpose, pageRefreshRevision]);
  function showTask(kind: string | undefined) {
    const submitted = kind === "status" ? "status" : "inventory";
    if (purpose && purpose !== submitted) changePurpose(submitted);
    else void load();
    setRefresh((n) => n + 1);
  }
  function changePurpose(next: Purpose | "") {
    setPurpose(next);
    setTasks([]);
  }
  async function submit(forceFull = false, kind: "inventory" | "status" = "inventory") {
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
        purpose: kind,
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
      showTask(body.purpose);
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
          (task.purpose ?? "inventory") === (request.purpose ?? "inventory") &&
          task.operator_id === request.operator_id,
      );
      if (!found)
        throw new Error(
          "暂未查到匹配任务，可继续使用原编号重试；请勿重复发起。",
        );
      remember(null);
      showTask(request.purpose);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "原编号查询失败");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="panel sync-tasks">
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
          <button onClick={() => { void load(); setRefresh((n) => n + 1); }}>刷新</button>
        </div>
      </div>
      {(source || pending) && (
        <TableToolbar>
          {Object.keys(customerSources).length + Number(options?.demo_enabled ?? false) > 1 && (
            <select
              aria-label="同步数据源"
              disabled={busy || !!pending}
              value={source ?? ""}
              onChange={(e) => setPreferredSource(e.target.value)}
            >
              {options?.demo_enabled && <option value="demo">模拟数据</option>}
              {Object.entries(customerSources).map(([sourceId, operatorId]) => (
                <option key={sourceId} value={sourceId}>
                  {operatorName(operatorId)}
                </option>
              ))}
            </select>
          )}
          {canWrite && (
            <>
              {source === "demo" && <select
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
              </select>}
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
                <>
                  <FullPullButton
                    operator={operators.find((o) => o.id === selectedOperator)?.name}
                    disabled={busy || !selectedOperator}
                    onConfirm={() => void submit(true)}
                  />
                  <button className="outline" disabled={busy || !selectedOperator}
                    onClick={() => void submit(false, "status")}>同步枪口状态</button>
                </>
              )}
            </>
          )}
        </TableToolbar>
      )}
      {globalScope && source && source !== "demo" && selectedOperator && (
        <SyncQuality
          key={source + ":" + selectedOperator}
          source={source} operatorId={selectedOperator} name={operatorName(selectedOperator)}
          csrf={csrf} refresh={refresh} disabled={busy || !!pending}
        />
      )}
      {customerInterface && selectedOperator === options?.customer_operator_id && (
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
            {pending.operator_id}{pending.force_full && " · 全量拉取"}
            {pending.purpose === "status" && " · 枪口状态同步"}。结果未确认时使用原编号重试或查询。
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
      <TableToolbar>
        <select aria-label="任务类型" value={purpose} disabled={busy}
          onChange={(event) => changePurpose(event.target.value as Purpose | "")}>
          <option value="">全部任务类型</option>
          {Object.entries(purposes).map(([value, label]) =>
            <option key={value} value={value}>{label}</option>)}
        </select>
        <span className="table-toolbar-note">全部数据源 · 最近 50 条 · 北京时间</span>
      </TableToolbar>
      {taskError && <p role="alert" className="error">{taskError}</p>}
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
                "运营商",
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
                <td className="record-list-key">
                  SYNC-{t.id}<br />
                  <small>{purposes[t.purpose as Purpose] ?? "场站同步"} {t.query_day}</small>
                  {t.trigger && <div className="cell-meta">{pullTrigger(t.trigger)}</div>}
                </td>
                <td className="sync-task-source">
                  {t.source === "demo" ? "模拟数据" : t.source}
                  <br />
                  <small>{t.request_key}</small>
                  {t.pull_mode && <div>{pullMode(t)} · {t.query_since ? "起始（北京）" : ""}{queryStart(t)}</div>}
                </td>
                <td className="sync-task-operator">{operatorName(t.operator_id)}</td>
                <td>{taskStatus(t)}</td>
                <td>{t.attempts}</td>
                <td className="sync-result">
                  {taskResult(t)}
                  {t.ledger_stations != null && <div>台账共 {t.ledger_stations} 座场站</div>}
                  {canReadOrders && t.purpose === "orders" && t.difference_count != null && (
                    <div className="row-links">
                      <RowLink label={"查看对账详情 SYNC-" + t.id} onClick={() => setSelected(t)}>
                        {t.difference_count ? t.difference_count + " 条差异" : "核对一致"} · 查看对账
                      </RowLink>
                    </div>
                  )}
                </td>
                <td>
                  {pullTime(t.created_at)}
                  {t.completed_at && (
                    <>
                      <br />
                      <small>
                        完成 {pullTime(t.completed_at)}
                      </small>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!tasks.length && !taskError && <p className="empty">{purpose ? "暂无此类任务" : "尚未发起同步任务"}</p>}
      </div>
      {canReadOrders && (
        <SyncReconciliation task={selected} operator={selected ? operatorName(selected.operator_id) : ""}
          onClose={() => setSelected(undefined)} />
      )}
    </section>
  );
}
