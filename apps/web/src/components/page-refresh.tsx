"use client";

import { RefreshCw, X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

const Revision = createContext(0);
const RequestRefresh = createContext<() => void>(() => {});

export function PageRefreshProvider({ children }: { children: ReactNode }) {
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  return (
    <Revision.Provider value={revision}>
      <RequestRefresh.Provider value={refresh}>
        {children}
      </RequestRefresh.Provider>
    </Revision.Provider>
  );
}

/** Read-only refresh signal: subscribers retain their own applied queries and form state. */
export function usePageRefresh() {
  return useContext(Revision);
}

const REFRESH_HINT = "刷新当前列表与概览，保留筛选和未保存输入；详情请重新打开。";
/** Success notices fade after this long; failures stay until closed or the page changes. */
const NOTICE_MS = 10_000;

export function PageRefreshButton({
  scope,
  onRefresh,
  variant = "button",
}: {
  scope: string;
  onRefresh: () => Promise<void>;
  /** `icon`: a header icon button whose result appears as a dismissible notice under the header. */
  variant?: "button" | "icon";
}) {
  const request = useContext(RequestRefresh);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const lock = useRef(false),
    currentScope = useRef(scope),
    mounted = useRef(true);
  currentScope.current = scope;
  useEffect(() => {
    setNotice("");
    setFailed(false);
  }, [scope]);
  useEffect(() => {
    if (!notice || failed || variant !== "icon") return;
    const timer = window.setTimeout(() => setNotice(""), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice, failed, variant]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function refresh() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setFailed(false);
    setNotice("");
    const startedScope = scope;
    // Only the mounted page observes this revision; no component key/remount or form reset.
    request();
    try {
      await onRefresh();
      if (mounted.current && startedScope === currentScope.current)
        setNotice(
          "已发起列表与概览刷新，请查看各区块加载或错误状态。详情与未保存内容保留，需更新详情时请重新打开。",
        );
    } catch (error) {
      if (mounted.current && startedScope === currentScope.current) {
        setFailed(true);
        setNotice(
          error instanceof Error
            ? error.message
            : "概览刷新失败，请重试；列表结果请查看各区块状态。",
        );
      }
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  if (variant === "icon")
    return (
      <div className="page-refresh-controls" data-variant="icon">
        <button
          type="button"
          className="icon-button"
          disabled={busy}
          aria-busy={busy || undefined}
          aria-label="刷新数据"
          title={`刷新数据：${REFRESH_HINT}`}
          onClick={() => void refresh()}
        >
          <RefreshCw size={18} aria-hidden="true" className={busy ? "spin" : undefined} />
        </button>
        {notice && (
          <div className={failed ? "page-refresh-notice is-error" : "page-refresh-notice"}>
            <p
              className={failed ? "error" : "muted"}
              role={failed ? "alert" : "status"}
            >
              {notice}
            </p>
            <button
              type="button"
              className="icon-button"
              aria-label="关闭刷新提示"
              onClick={() => setNotice("")}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    );
  return (
    <div className="page-refresh-controls">
      <button
        type="button"
        className="outline"
        disabled={busy}
        onClick={() => void refresh()}
        title={REFRESH_HINT}
      >
        {busy ? "正在刷新概览…" : "刷新数据"}
      </button>
      {notice && (
        <p
          className={failed ? "error" : "muted"}
          role={failed ? "alert" : "status"}
        >
          {notice}
        </p>
      )}
    </div>
  );
}
