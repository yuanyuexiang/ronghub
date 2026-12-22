"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";
import { CopyLog, LogTabs } from "./charging-push-log";
import { pushTime } from "./charging-push-panel";

type Call = ApiSchemas["PullCall"];
type Detail = ApiSchemas["PullRecordDetail"];
type Log = ApiSchemas["PullLogView"];
const tabs = ["请求报文", "请求参数", "响应报文", "解密数据", "解析与入库"] as const;
type Tab = typeof tabs[number];
const content = {
  请求报文: "request_json", 请求参数: "params_json", 响应报文: "response_json",
  解密数据: "decoded_json", 解析与入库: "parsed_json",
} as const;
const labels = {
  请求报文: "原始请求", 请求参数: "加密前的请求参数", 响应报文: "原始响应",
  解密数据: "解密后的响应数据", 解析与入库: "平台解析结果",
};
function description(call: Call) {
  const name = call.method === "query_token" ? "获取令牌" : "场站第 " + call.page + " 页";
  return name + (call.error ? "（异常）" : "") + " · 第 " + call.attempt + " 次执行 · 请求 " + call.sequence;
}

export function PullPackets({ item, canView, revision, method }: {
  item: Detail; canView: boolean; revision: string; method: Call["method"] | "";
}) {
  const [selected, setSelected] = useState<number>();
  const [tab, setTab] = useState<Tab>("请求报文");
  const { calls } = item;
  const matching = method ? calls.filter((call) => call.method === method) : calls;
  const latest = matching.filter((call) => call.attempt === item.attempts);
  const active = calls.find((entry) => entry.id === selected)
    ?? (item.error ? latest.findLast((entry) => entry.error) : undefined)
    ?? latest.find((entry) => !entry.error && entry.method === (method || "query_stations_info"))
    ?? matching[matching.length - 1]
    ?? calls[calls.length - 1];
  const index = calls.indexOf(active);
  return (
    <>
      <div className="pull-calls">
        <div className="pull-selector">
          <label>请求明细
            <select aria-label="选择请求" value={active.id} onChange={(e) => setSelected(Number(e.target.value))}>
              {calls.map((call) => <option value={call.id} key={call.id}>{description(call)}</option>)}
            </select>
          </label>
          <div className="pull-stepper">
            <button type="button" className="outline" aria-label="上一个请求" disabled={index === 0}
              onClick={() => setSelected(calls[index - 1].id)}><ChevronLeft size={16} /></button>
            <span>{index + 1} / {calls.length}</span>
            <button type="button" className="outline" aria-label="下一个请求" disabled={index + 1 === calls.length}
              onClick={() => setSelected(calls[index + 1].id)}><ChevronRight size={16} /></button>
          </div>
        </div>
        <div className="receipt-log-heading">
          <strong>POST {active.method}</strong>
          <span>{pushTime(active.requested_at)} 请求</span>
          <span>{active.http_status ? "HTTP " + active.http_status : "未收到响应"}</span>
          <span>{active.duration_ms} ms</span>
        </div>
        {active.error && <p className="receipt-log-reason">{active.error}</p>}
        {active.attempt < item.attempts && <p className="muted">本次执行未入库，任务已重试。</p>}
      </div>
      {!canView ? <p className="empty">查看报文需要本企业的接入申报权限。</p>
        : !active.available ? <p className="empty">该请求未留存报文或已过期。</p>
        : (
          <LogTabs label="拉取报文详情" tabs={tabs} tab={tab} setTab={setTab}>
            <Packet key={active.id + "-" + revision} task={item} call={active} tab={tab} />
          </LogTabs>
        )}
    </>
  );
}

// Older tasks have no stored scope. Use only this authorized call's original parameters.
function historicalScope(params: string) {
  try {
    const data = JSON.parse(params);
    if (!Number.isInteger(data?.PageNo) || !Number.isInteger(data.PageSize)) return null;
    if (!("LastQueryTime" in data)) return "全量拉取 · 不限时间";
    if (typeof data.LastQueryTime === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(data.LastQueryTime))
      return "增量同步 · 查询起始时间（北京）" + data.LastQueryTime;
  } catch {
    // Missing or masked parameters cannot establish a mode.
  }
  return null;
}

function Packet({ task, call, tab }: { task: Detail; call: Call; tab: Tab }) {
  const [result, setResult] = useState<{ log?: Log; error?: string }>({});
  useEffect(() => {
    const controller = new AbortController();
    typedApi.GET("/api/v1/charging-interfaces/me/records/{task_id}/calls/{call_id}", {
      params: { path: { task_id: task.id, call_id: call.id } },
      signal: controller.signal, cache: "no-store",
    }).then(({ data, error, response }) => {
      if (!controller.signal.aborted) {
        setResult(data ? { log: data } : { error: response.status === 404
          ? "该请求未留存报文或已过期。" : apiError(error, "读取拉取报文失败，请刷新重试") });
      }
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ error: "读取拉取报文失败，请刷新重试" });
    });
    return () => controller.abort();
  }, [task.id, call.id]);
  if (result.error) return <p className="empty error" role="alert">{result.error}</p>;
  const log = result.log;
  if (!log) return <p className="empty" role="status">正在读取拉取报文…</p>;
  const text = log[content[tab]];
  const auth = call.method === "query_token";
  const parsed = tab === "解析与入库";
  const scope = !auth && !task.pull_mode ? historicalScope(log.params_json) : null;
  const missing = parsed && auth ? "令牌请求用于鉴权，不涉及场站入库。"
    : tab === "响应报文" ? "未收到可展示的 JSON 响应报文。"
    : "本次请求没有可展示的解析数据，请核对响应和错误信息。";
  return (
    <div className="receipt-log">
      <div className="pull-url"><strong>请求地址</strong> <code>{log.url}</code></div>
      {scope && <p className="muted">本次请求参数显示为{scope}</p>}
      {log.masked && <small className="muted">{auth
        ? "已隐藏密钥、访问令牌及鉴权密文。"
        : "已隐藏未通过验证的报文内容、敏感字段或授权范围外的数据。"}</small>}
      {parsed && !auth && (task.purpose === "verify" || task.status !== "succeeded" || call.attempt !== task.attempts) && (
        <p className="muted">{task.purpose === "verify" ? "此任务仅校验数据，不写入台账。" : "本次执行未写入台账。"}</p>
      )}
      {text ? <JsonViewer key={tab} tab={tab} text={text} expires={log.expires_at} /> : <p className="empty">{missing}</p>}
    </div>
  );
}

// Keep the server's JSON text intact, including decimal digits and long identifiers.
function JsonViewer({ tab, text, expires }: { tab: Tab; text: string; expires: string }) {
  const [expanded, setExpanded] = useState(true);
  return (
    <div className="receipt-log-viewer">
      <div className="receipt-log-toolbar">
        <span>{labels[tab]}<small>保留至 {pushTime(expires)}（北京时间）</small></span>
        <div className="receipt-log-copy">
          <button type="button" className="outline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? "折叠" : "展开"}
          </button>
          <CopyLog text={text} />
        </div>
      </div>
      {expanded && <pre tabIndex={0} aria-label={tab + "内容"}>{text}</pre>}
    </div>
  );
}
