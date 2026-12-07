"use client";

import { Bell, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePageRefresh } from "./page-refresh";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";

export type InboxItem = ApiSchemas["InboxItem"];
type InboxPage = ApiSchemas["InboxPage"];
type Kind = "tasks" | "messages";

const time = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});
const pageSize = 20;

export function InboxBell({
  csrf,
  onNavigate,
}: {
  csrf: string;
  onNavigate: (item: InboxItem) => boolean;
}) {
  const pageRefresh = usePageRefresh();
  const [count, setCount] = useState<ApiSchemas["InboxCounter"]>({
    pending: 0,
    unread: 0,
  });
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>("tasks");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<InboxPage | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState("");
  const [marking, setMarking] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const newestCount = useRef(0);

  const refreshCount = useCallback(async (signal?: AbortSignal) => {
    const sequence = ++newestCount.current;
    try {
      const { data } = await typedApi.GET("/api/v1/inbox/count", {
        signal,
        cache: "no-store",
      });
      if (data && sequence === newestCount.current && !signal?.aborted)
        setCount(data);
    } catch {
      // Keep the last known count during a network interruption.
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      if (document.visibilityState === "visible") {
        void refreshCount(controller.signal);
        if (open) setVersion((value) => value + 1);
      }
    };
    if (!open) refresh();
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [open, pageRefresh, refreshCount]);

  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }
    function onOutside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    }
    root.current?.addEventListener("keydown", onEscape);
    document.addEventListener("pointerdown", onOutside);
    const element = root.current;
    return () => {
      element?.removeEventListener("keydown", onEscape);
      document.removeEventListener("pointerdown", onOutside);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const sequence = ++newestCount.current;
    typedApi
      .GET("/api/v1/inbox", {
        params: { query: { kind, offset } },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "通知读取失败"));
        if (!data.items.length && offset > 0) {
          setOffset(0);
          return;
        }
        setPage(data);
        setError("");
        if (sequence === newestCount.current) setCount(data);
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : "通知读取失败");
      });
    return () => controller.abort();
  }, [open, kind, offset, version, pageRefresh]);

  async function markRead(key?: string) {
    setMarking(true);
    try {
      const { data, error } = await typedApi.POST("/api/v1/inbox/read", {
        headers: { "x-csrf-token": csrf },
        body: { key },
      });
      if (!data) throw new Error(apiError(error, "更新已读状态失败"));
      void refreshCount();
      setVersion((value) => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "更新已读状态失败");
    } finally {
      setMarking(false);
    }
  }

  function switchList(next: Kind, nextOffset = 0) {
    setPage(null);
    setError("");
    setOffset(nextOffset);
    setKind(next);
  }

  const total = count.pending + count.unread;
  return (
    <div ref={root} className="workspace-inbox">
      <button
        ref={trigger}
        type="button"
        className="icon-button inbox-trigger"
        aria-label={
          total
            ? `通知中心，${count.pending} 项待办，${count.unread} 条未读`
            : "通知中心"
        }
        aria-controls={open ? "workspace-inbox" : undefined}
        aria-expanded={open}
        title="通知中心"
        onClick={() => {
          if (!open) {
            setPage(null);
            setError("");
            setOffset(0);
            setKind(
              count.pending > 0 || count.unread === 0 ? "tasks" : "messages",
            );
          }
          setOpen(!open);
        }}
      >
        <Bell size={18} aria-hidden="true" />
        {total > 0 && (
          <span className="inbox-badge" aria-hidden="true">
            {total > 99 ? "99+" : total}
          </span>
        )}
      </button>
      {open && (
        <section
          id="workspace-inbox"
          className="inbox-panel"
          aria-labelledby="workspace-inbox-title"
        >
          <div className="inbox-heading">
            <h2 id="workspace-inbox-title">通知中心</h2>
            <button
              ref={closeButton}
              type="button"
              className="icon-button"
              aria-label="关闭通知中心"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
              }}
            >
              <X size={17} aria-hidden="true" />
            </button>
          </div>
          <div className="inbox-toolbar">
            <div className="inbox-switch" aria-label="通知类型">
              <button
                type="button"
                aria-pressed={kind === "tasks"}
                onClick={() => kind !== "tasks" && switchList("tasks")}
              >
                待办{count.pending > 0 && <span>{count.pending}</span>}
              </button>
              <button
                type="button"
                aria-pressed={kind === "messages"}
                onClick={() => kind !== "messages" && switchList("messages")}
              >
                消息{count.unread > 0 && <span>{count.unread}</span>}
              </button>
            </div>
            {kind === "messages" && count.unread > 0 && (
              <button
                type="button"
                className="inbox-read-all"
                disabled={marking}
                onClick={() => void markRead()}
              >
                全部已读
              </button>
            )}
          </div>
          {error && (
            <div className="inbox-status" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="inbox-read-all"
                onClick={() => setVersion((value) => value + 1)}
              >
                重试读取
              </button>
            </div>
          )}
          {!page && !error && (
            <p className="inbox-status" role="status">
              正在读取…
            </p>
          )}
          {page && page.items.length === 0 && (
            <p className="inbox-status">
              {kind === "tasks" ? "暂无待办事项" : "暂无消息"}
            </p>
          )}
          {page && page.items.length > 0 && (
            <ul className="inbox-items">
              {page.items.map((item) => (
                <li key={item.key}>
                  <button
                    type="button"
                    className="inbox-item"
                    onClick={() => {
                      if (!onNavigate(item)) return;
                      if (item.unread) void markRead(item.key);
                      setOpen(false);
                    }}
                  >
                    <span className="inbox-item-title">
                      {item.unread && (
                        <span className="inbox-unread" aria-label="未读" />
                      )}
                      <strong>{item.title}</strong>
                      {item.urgent && (
                        <span className="inbox-urgent">紧急</span>
                      )}
                      <time dateTime={item.occurred_at}>
                        {time.format(new Date(item.occurred_at))}
                      </time>
                    </span>
                    <span className="inbox-item-subject">{item.subject}</span>
                    {item.note && (
                      <span className="inbox-item-note">{item.note}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {page && (offset > 0 || page.has_more) && (
            <div className="inbox-pagination">
              <button
                type="button"
                className="icon-button"
                disabled={!offset}
                aria-label="上一页通知"
                onClick={() => switchList(kind, offset - pageSize)}
              >
                <ChevronLeft size={16} aria-hidden="true" />
              </button>
              <span>第 {offset / pageSize + 1} 页</span>
              <button
                type="button"
                className="icon-button"
                disabled={!page.has_more}
                aria-label="下一页通知"
                onClick={() => switchList(kind, offset + pageSize)}
              >
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
