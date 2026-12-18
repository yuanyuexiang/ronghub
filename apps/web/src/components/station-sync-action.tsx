"use client";

import { useEffect, useRef, useState } from "react";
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
      if (!stations && !excluded && !invalid) return "最近一次同步完成，暂无新增或更新的场站。";
      const changes = stations_created != null && stations_updated != null
        ? `（新增 ${stations_created} 座，更新 ${stations_updated} 座）`
        : "";
      return `最近一次同步完成，处理 ${stations} 座场站${changes}、${equipment} 台设备、${connectors} 个枪口。${excluded ? `授权范围外 ${excluded} 座。` : ""}${invalid ? `待核对 ${invalid} 条。` : ""}`;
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

// The list polls the latest task. The pull configuration already includes its
// status, so that page can refresh the inventory and the task in one request.
export function StationSyncButton({
  csrf,
  disabled,
  running,
  onResult,
}: {
  csrf: string;
  disabled: boolean;
  running: boolean;
  onResult: (
    result: { task: SyncTask; error?: never } | { error: string; task?: never },
  ) => void;
}) {
  const [busy, setBusy] = useState(false);
  const pendingKey = useRef<string | null>(null);
  const posting = useRef(false);

  async function sync() {
    if (disabled || running || posting.current) return;
    posting.current = true;
    setBusy(true);
    try {
      const key = (pendingKey.current ??= requestKey());
      const { data, error, response } = await typedApi.POST(
        "/api/v1/sync/tasks/me",
        {
          headers: { "x-csrf-token": csrf },
          body: { request_key: key },
        },
      );
      if (response.status < 500) pendingKey.current = null;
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

  return (
    <button
      type="button"
      className="outline"
      disabled={disabled || busy || running}
      onClick={() => void sync()}
    >
      {busy || running ? "同步中…" : "同步电站"}
    </button>
  );
}
