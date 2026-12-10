"use client";

import { useEffect, useRef, useState } from "react";
import { requestKey } from "../lib/request-key";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";

type SyncTask = ApiSchemas["SyncTaskItem"];
const isRunning = (task?: SyncTask | null) =>
  task != null && ["pending", "running", "retry"].includes(task.status);

function taskMessage(task?: SyncTask | null) {
  if (!task) return "";
  switch (task.status) {
    case "pending": return "同步任务已提交，等待执行。";
    case "running": return "正在从数据提供方拉取电站台账…";
    case "retry": return "连接暂时失败，后台将重试。";
    case "failed": return task.error || "同步失败，请检查接口配置后重试。";
    case "succeeded": {
      const { stations = 0, equipment = 0, connectors = 0, excluded = 0, invalid = 0 } = task.result ?? {};
      if (!stations && !excluded && !invalid) return "最近一次同步完成，暂无新增或更新的场站。";
      return `最近一次同步完成，处理 ${stations} 座场站、${equipment} 台设备、${connectors} 个枪口。${excluded ? `授权范围外 ${excluded} 座。` : ""}${invalid ? `待核对 ${invalid} 条。` : ""}`;
    }
    default: return "";
  }
}

export function StationSyncAction({ csrf, disabled }: { csrf: string; disabled: boolean }) {
  const [state, setState] = useState<ApiSchemas["OwnStationSync"]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const pageRevision = usePageRefresh();
  const pendingKey = useRef<string | null>(null);
  const posting = useRef(false);
  const running = isRunning(state?.task);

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
        if (data.available && isRunning(data.task)) timer = setTimeout(load, 2500);
      } catch {
        if (!controller.signal.aborted) {
          setReadError(true);
          if (running) timer = setTimeout(load, 4000);
        }
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [pageRevision, refresh, running]);

  async function sync() {
    if (!state?.available || disabled || running || posting.current) return;
    posting.current = true;
    setBusy(true);
    setError("");
    const key = pendingKey.current ??= requestKey();
    try {
      const { data, error, response } = await typedApi.POST("/api/v1/sync/tasks/me", {
        headers: { "x-csrf-token": csrf },
        body: { request_key: key },
      });
      if (response.status < 500) pendingKey.current = null;
      if (!data) throw Error(apiError(error, "同步电站请求失败"));
      setState({ available: true, task: data });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "同步电站请求失败");
    } finally {
      setBusy(false);
      posting.current = false;
      setRefresh((value) => value + 1);
    }
  }

  if (!state?.available) return null;
  const notice = error || (readError ? "暂时无法读取同步状态，请刷新后核对。" : taskMessage(state.task));
  const failed = error || readError || state.task?.status === "failed";
  return (
    <>
      <button type="button" className="outline" disabled={disabled || busy || running} onClick={() => void sync()}>
        {busy || running ? "同步中…" : "同步电站"}
      </button>
      {notice && (
        <span className={failed ? "station-sync-notice error" : "station-sync-notice muted"} role={failed ? "alert" : "status"}>
          {notice}
        </span>
      )}
    </>
  );
}
