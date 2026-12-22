"use client";

import { useEffect, useRef, useState } from "react";
import { emptyPull, pullMode, queryStart } from "../lib/station-pull";
import { ConfirmDialog } from "./list-kit";
import { requestKey } from "../lib/request-key";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
import { useCapability, useGlobalScope } from "./permissions";

type SyncTask = ApiSchemas["SyncTaskItem"];
export const isSyncRunning = (status?: string | null) =>
  status === "pending" || status === "running" || status === "retry";

export function useCanSyncStations() {
  const hasAccessMenu = useCapability("applications.read");
  const canRead = useCapability("stations.read");
  const globalScope = useGlobalScope();
  return hasAccessMenu && canRead && globalScope;
}

function taskMessage(task?: SyncTask | null) {
  if (!task) return "";
  switch (task.status) {
    case "pending": return "同步任务已提交，等待执行。";
    case "running": return "正在从数据提供方拉取电站台账…";
    case "retry": return "连接暂时失败，后台将重试。";
    case "failed": return task.error || "同步失败，请检查接口配置后重试。";
    case "succeeded": {
      const {
        stations = 0, stations_created, stations_updated,
        equipment = 0, connectors = 0, excluded = 0, invalid = 0,
      } = task.result ?? {};
      const label = task.pull_mode ? pullMode(task) + (invalid ? "完成" : "成功") : "最近一次同步完成";
      const ledger = task.ledger_stations == null ? "" : `，台账共 ${task.ledger_stations} 座场站`;
      const since = task.query_since ? `查询起始时间（北京）${queryStart(task)}。` : "";
      const empty = emptyPull(task);
      if (empty) return `${label}，${empty}${ledger}。${since}`;
      const changes = stations_created != null && stations_updated != null
        ? `（新增 ${stations_created} 座，更新 ${stations_updated} 座）`
        : "";
      return `${label}，处理 ${stations} 座场站${changes}、${equipment} 台设备、${connectors} 个枪口${ledger}。${excluded ? `授权范围外 ${excluded} 座。` : ""}${invalid ? `待核对 ${invalid} 条。` : ""}${since}`;
    }
    default: return "";
  }
}

export function StationSyncAction({
  csrf,
  disabled,
  onCompleted,
}: {
  csrf: string;
  disabled: boolean;
  onCompleted?: (taskId: number) => void;
}) {
  const [state, setState] = useState<ApiSchemas["OwnStationSync"]>();
  const [error, setError] = useState("");
  const [readError, setReadError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const pageRevision = usePageRefresh();
  const running = isSyncRunning(state?.task?.status);
  const polling = running || !!state?.verifying;
  const previousTask = useRef<SyncTask | null | undefined>(undefined);

  useEffect(() => {
    if (!state) return;
    // A completed task on the first read is already reflected in the initial list.
    const previous = previousTask.current;
    const task = state.task;
    previousTask.current = task ?? null;
    if (
      previous !== undefined && task?.status === "succeeded" &&
      (previous?.id !== task.id || previous.status !== "succeeded")
    ) {
      onCompleted?.(task.id);
    }
  }, [state, onCompleted]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const { data } = await typedApi.GET("/api/v1/sync/tasks/me", {
          signal: controller.signal,
          cache: "no-store",
        });
        if (controller.signal.aborted) return;
        if (!data) throw Error("同步状态读取失败");
        setState(data);
        setReadError(false);
        if (data.verifying || (data.available && isSyncRunning(data.task?.status)))
          timer = setTimeout(load, 2500);
      } catch {
        if (!controller.signal.aborted) {
          setReadError(true);
          if (polling) timer = setTimeout(load, 4000);
        }
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [pageRevision, refresh, polling]);

  const notice =
    error ||
    (readError
      ? "暂时无法读取同步状态，请刷新后核对。"
      : state?.available === false
        ? state.unavailable_reason || "主动拉取尚未启用，请在「接口配置」中查看接入状态。"
        : taskMessage(state?.task));
  const failed = error || readError || state?.task?.status === "failed";
  return (
    <>
      <StationSyncButton
        csrf={csrf}
        disabled={disabled || !state?.available || readError}
        running={running}
        onResult={(result) => {
          setError(result.error ?? "");
          if (result.task)
            setState({ available: true, verifying: false, task: result.task });
          setRefresh((value) => value + 1);
        }}
      />
      {notice && (
        <span
          className={
            failed ? "station-sync-notice error" : "station-sync-notice muted"
          }
          role={failed ? "alert" : "status"}
        >
          {notice}
        </span>
      )}
    </>
  );
}

export function FullPullButton({ disabled, onConfirm, operator }: {
  disabled: boolean;
  onConfirm: () => void;
  operator?: string;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <button type="button" className="outline" disabled={disabled} onClick={() => setConfirm(true)}>
        全量拉取
      </button>
      {confirm && (
        <ConfirmDialog
          title="全量拉取场站"
          message={`将查询${operator ? "「" + operator + "」" : ""}授权范围内的全部场站，不限更新时间，可能需要更长时间。只新增或更新返回的数据，未返回的场站会保留。下次同步仍按默认方式执行。`}
          confirmLabel="确认全量拉取"
          confirmDisabled={disabled}
          onCancel={() => setConfirm(false)}
          onConfirm={() => { setConfirm(false); onConfirm(); }}
        />
      )}
    </>
  );
}

// The list polls the latest task. The pull configuration already includes its
// status, so that page can refresh the inventory and the task in one request.
export function StationSyncButton({
  csrf,
  disabled,
  running,
  allowFull = false,
  onResult,
}: {
  csrf: string;
  disabled: boolean;
  running: boolean;
  allowFull?: boolean;
  onResult: (
    result: { task: SyncTask; error?: never } | { error: string; task?: never },
  ) => void;
}) {
  const [busy, setBusy] = useState(false);
  const pendingKeys = useRef<Partial<Record<"auto" | "full", string>>>({});
  const posting = useRef(false);

  async function sync(mode: "auto" | "full") {
    if (disabled || running || posting.current) return;
    posting.current = true;
    setBusy(true);
    try {
      const key = (pendingKeys.current[mode] ??= requestKey());
      const { data, error, response } = await typedApi.POST(
        "/api/v1/sync/tasks/me",
        {
          headers: { "x-csrf-token": csrf },
          body: { request_key: key, force_full: mode === "full" },
        },
      );
      if (response.status < 500) delete pendingKeys.current[mode];
      if (!data) throw Error(apiError(error, "同步电站请求失败"));
      onResult({ task: data });
    } catch (failure) {
      onResult({
        error: failure instanceof Error ? failure.message : "同步电站请求失败",
      });
    } finally {
      setBusy(false);
      posting.current = false;
    }
  }

  const unavailable = disabled || busy || running;
  return (
    <>
      <button
        type="button"
        className="outline"
        title="默认增量同步，首次或没有有效同步时间时全量拉取"
        disabled={unavailable}
        onClick={() => void sync("auto")}
      >
        {busy || running ? "同步中…" : "同步电站"}
      </button>
      {allowFull && <FullPullButton disabled={unavailable} onConfirm={() => void sync("full")} />}
    </>
  );
}
