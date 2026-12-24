"use client";

import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";
import { StatusTag } from "./ui/status-tag";

function energy(value: string | null) {
  return value == null ? "—" : value + " kWh";
}

export function SyncReconciliation({
  task, operator, onClose,
}: {
  task?: ApiSchemas["SyncTaskItem"];
  operator: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<ApiSchemas["OrderReconciliation"]>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!task) {
      setData(undefined);
      setError("");
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    typedApi.GET("/api/v1/sync/tasks/{task_id}/reconciliation", {
      params: { path: { task_id: task.id } }, signal, cache: "no-store",
    }).then((result) => {
      if (signal.aborted) return;
      if (!result.data) throw Error(apiError(result.error, "读取对账结果失败"));
      setData(result.data);
    }).catch((e) => {
      if (!signal.aborted) setError(e instanceof Error ? e.message : "读取对账结果失败");
    });
    return () => controller.abort();
  }, [task]);

  if (!task) return null;
  return (
    <div className="modal-backdrop">
      <section className="modal wide sync-interface sync-comparison" role="dialog" aria-modal="true" aria-label="订单对账详情">
        <div className="pull-heading">
          <h3>订单对账详情</h3>
          {data && (
            <StatusTag tone={data.difference_count ? "warning" : "success"}>
              {data.difference_count ? data.difference_count + " 条差异" : "核对一致"}
            </StatusTag>
          )}
          <button className="icon-button" aria-label="关闭对账详情" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <p>SYNC-{task.id} · {operator} · {task.source} · 业务日 {task.query_day}（北京）</p>
        {error ? <p className="error" role="alert">{error}</p> : !data ? (
          <p role="status">正在读取对账结果…</p>
        ) : (
          <>
            <dl>
              <div><dt>供数方订单</dt><dd>{data.upstream_orders} 笔 · {energy(data.upstream_kwh)}</dd></div>
              <div><dt>平台补拉后订单</dt><dd>{data.local_orders} 笔 · {energy(data.local_kwh)}</dd></div>
            </dl>
            <dl>
              <div><dt>匹配订单</dt><dd>{data.matched_orders} 笔</dd></div>
              <div><dt>重复订单</dt><dd>{data.duplicate_orders} 笔</dd></div>
              <div><dt>本次补齐</dt><dd>{data.recovered_orders} 笔</dd></div>
            </dl>
            {data.differences.length > 0 && (
              <div className="table-wrap" role="region" aria-label="订单差异明细" tabIndex={0}>
                <table>
                  <thead>
                    <tr><th>订单标识（脱敏）</th><th>差异原因</th><th>供数方电量</th><th>平台电量</th></tr>
                  </thead>
                  <tbody>
                    {data.differences.map((item, index) => (
                      <tr key={index}>
                        <td data-label="订单标识">{item.order_hint}</td>
                        <td data-label="差异原因">{item.reason}</td>
                        <td data-label="供数方电量">{energy(item.upstream_kwh)}</td>
                        <td data-label="平台电量">{energy(item.local_kwh)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {data.truncated && <p>仅展示前 {data.differences.length} 条差异，共 {data.difference_count} 条。</p>}
          </>
        )}
      </section>
    </div>
  );
}
