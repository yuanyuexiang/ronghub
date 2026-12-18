"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";
import { pushMethods, pushTime } from "./charging-push-panel";

type Receipt = ApiSchemas["ReceiptSummary"];
type Log = ApiSchemas["ReceiptLogView"];
const tabs = ["基本信息", "原始报文", "解密数据", "响应报文"] as const;
type Tab = (typeof tabs)[number];

export function ReceiptTabs({ enabled, receipt, revision, children }: {
  enabled: boolean;
  receipt: Receipt;
  revision: string;
  children: ReactNode;
}) {
  const [tab, setTab] = useState<Tab>("基本信息");
  if (!enabled) return children;
  return (
    <LogTabs label="推送记录详情" tabs={tabs} tab={tab} setTab={setTab}>
      <ReceiptPanel key={revision} receipt={receipt} tab={tab}>{children}</ReceiptPanel>
    </LogTabs>
  );
}

export function LogTabs<T extends string>({ label, tabs, tab, setTab, children }: {
  label: string;
  tabs: readonly T[];
  tab: T;
  setTab: (next: T) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <>
      <div className="tab-strip receipt-tabs" role="tablist" aria-label={label}>
        {tabs.map((label, index) => (
          <button key={label} id={id + index} type="button" role="tab" aria-selected={tab === label}
            aria-controls={id} tabIndex={tab === label ? 0 : -1} onClick={() => setTab(label)}
            onKeyDown={(event) => {
              const next = {
                ArrowRight: (index + 1) % tabs.length,
                ArrowLeft: (index + tabs.length - 1) % tabs.length,
                Home: 0, End: tabs.length - 1,
              }[event.key];
              if (next == null) return;
              event.preventDefault();
              setTab(tabs[next]);
              document.getElementById(id + next)?.focus();
            }}>
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={id} aria-labelledby={id + tabs.indexOf(tab)} tabIndex={0}>
        {children}
      </div>
    </>
  );
}

function ReceiptPanel({ receipt, tab, children }: { receipt: Receipt; tab: Tab; children: ReactNode }) {
  const [result, setResult] = useState<{ log?: Log; error?: string; missing?: boolean }>({});
  const showLog = tab !== "基本信息";
  useEffect(() => {
    if (!showLog) {
      setResult({});
      return;
    }
    const controller = new AbortController();
    typedApi.GET("/api/v1/charging-push/receipts/{receipt_id}/log", {
      params: { path: { receipt_id: receipt.id } }, signal: controller.signal, cache: "no-store",
    }).then(({ data, error, response }) => {
      if (controller.signal.aborted) return;
      if (data) setResult({ log: data });
      else if (response.status === 404) setResult({ missing: true });
      else setResult({ error: apiError(error, "读取推送报文失败，请刷新重试") });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ error: "读取推送报文失败，请刷新重试" });
    });
    return () => controller.abort();
  }, [receipt.id, showLog]);

  if (!showLog) return children;
  const { log, error, missing } = result;
  const text = tab === "原始报文" ? log?.request_json
    : tab === "解密数据" ? log?.decoded_json : log?.response_json;
  return (
    <div className="receipt-log">
      <div className="receipt-log-heading">
        <strong>{pushMethods[receipt.method]} · {receipt.is_test ? "联调" : "正式"}</strong>
        <span>{pushTime(receipt.received_at)} 接收</span>
      </div>
      {receipt.error && <p className="receipt-log-reason">{receipt.error}</p>}
      {error ? <p role="alert" className="error">{error}</p>
        : missing ? <p className="empty">该记录未留存报文或已过期，可在基本信息中查看处理结果。</p>
        : !log ? <p role="status" className="muted">正在读取报文…</p>
        : !text ? <p className="empty">未能解密或解析为 JSON 对象，请核对原始报文和接入配置。</p>
        : (
          <div className="receipt-log-viewer">
            <div className="receipt-log-toolbar">
              <span>
                {tab === "原始报文" ? "收到的加密请求"
                  : tab === "解密数据"
                    ? (log.decoded_complete ? "完整业务报文" : "无法重新解密，当前显示旧版脱敏数据")
                  : log.response_status === 0 ? "Status 0 · 已接受" : "Status 1 · 已拒绝"}
                <small>保留至 {pushTime(log.expires_at)}（北京时间）</small>
              </span>
              <CopyLog key={tab} text={text} />
            </div>
            <pre tabIndex={0} aria-label={tab + "内容"}>{text}</pre>
          </div>
        )}
    </div>
  );
}

export function CopyLog({ text }: { text: string }) {
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setMessage("已复制");
    } catch {
      setMessage("请手动复制下方内容");
    }
  }
  return (
    <div className="receipt-log-copy">
      {message && <span role="status">{message}</span>}
      <button type="button" className="outline" onClick={() => void copy()}>
        {message === "已复制" ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
        复制内容
      </button>
    </div>
  );
}
