"use client";
import { trimDecimal } from "../lib/decimal-text";

import { useEffect, useState } from "react";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
import { useCapability } from "./permissions";
import { useRecordFocus } from "./use-record-focus";
import { Pager, RowLink, TableToolbar } from "./list-kit";

type LedgerRecord = ApiSchemas["LedgerItem"];

function localTime(value: string | null | undefined) {
  return value
    ? new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "未留存";
}

export function SubsidyLedgerDetail({
  record,
  busy,
  onBack,
  onOpenApplication,
}: {
  record: LedgerRecord;
  busy: boolean;
  onBack: () => void;
  onOpenApplication: () => void;
}) {
  const [showOrders, setShowOrders] = useState(false);
  const [page, setPage] = useState(1);
  const [orders, setOrders] = useState<ApiSchemas["ChargingOrderPage"] | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const canOrders = useCapability("orders.read");
  const canExport = useCapability("subsidy.export");
  const canExportOrders = useCapability("orders.export");
  const revision = usePageRefresh();
  const workspaceRef = useRecordFocus(
    record.id,
    showOrders ? "orders" : "detail",
  );
  const claimId = record.id;
  useEffect(() => {
    if (!showOrders || !canOrders) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    typedApi
      .GET("/api/v1/subsidy/ledger/{claim_id}/orders", {
        params: { path: { claim_id: claimId }, query: { page } },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "读取参考订单失败"));
        const last = Math.max(1, Math.ceil(data.total / data.page_size));
        if (page > last) setPage(last);
        else setOrders(data);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setOrders(null);
          setError(
            reason instanceof Error ? reason.message : "读取参考订单失败",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [claimId, showOrders, canOrders, page, revision]);

  async function download(ordersExport: boolean) {
    setExporting(true);
    setExportError("");
    try {
      const path = ordersExport
        ? "/api/v1/subsidy/ledger/{claim_id}/orders/export"
        : "/api/v1/subsidy/ledger/{claim_id}/export";
      const { data, error } = await typedApi.GET(path, {
        params: { path: { claim_id: claimId } },
        parseAs: "blob",
        cache: "no-store",
      });
      if (!data) throw new Error(apiError(error, "导出失败"));
      const url = URL.createObjectURL(data);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `SUB-${claimId}-${ordersExport ? "参考订单" : "补贴明细"}.csv`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      setExportError(reason instanceof Error ? reason.message : "导出失败");
    } finally {
      setExporting(false);
    }
  }

  return (
    <section
      ref={workspaceRef}
      className="panel record-detail ledger-detail"
      aria-label="补贴明细"
    >
      <div className="panel-title">
        <div>
          <h2>补贴明细</h2>
          <p>
            SUB-{record.id} · {record.station_name}
          </p>
        </div>
        <button type="button" className="outline" aria-label="返回补贴台账" onClick={onBack}>
          返回
        </button>
      </div>
      <dl className="review-facts ledger-facts">
        <div>
          <dt>补贴年度</dt>
          <dd>{record.application_year ?? "未留存"}</dd>
        </div>
        <div>
          <dt>补贴生成时间</dt>
          <dd>{localTime(record.approved_at)}</dd>
        </div>
        <div>
          <dt>汇算补贴金额</dt>
          <dd>{record.base_amount} 元</dd>
        </div>
        <div>
          <dt>实际补贴金额</dt>
          <dd>{record.adjusted_amount} 元</dd>
        </div>
        <div>
          <dt>补贴周期</dt>
          <dd>
            {record.start_date} ~ {record.end_date}
          </dd>
        </div>
        <div>
          <dt>发放确认时间</dt>
          <dd>{record.recorded_disbursement_at ? localTime(record.recorded_disbursement_at) : "待发放"}</dd>
        </div>
      </dl>
      {exportError && !showOrders && (
        <p className="error inline-note" role="alert">
          {exportError}
        </p>
      )}
      {canExport && (
        <TableToolbar>
          <button
            type="button"
            className="outline"
            aria-label="导出补贴明细"
            disabled={exporting}
            onClick={() => void download(false)}
          >
            导出
          </button>
        </TableToolbar>
      )}
      <div className="table-wrap" role="region" aria-label="场站补贴明细，可横向滚动" tabIndex={0}>
        <table className="aligned-records fit-table">
          <thead>
            <tr>
              {["序号", "场站名称", "充电量（度）", "汇算补贴金额（元）", "实际补贴金额（元）", "操作"].map(
                (label) => (
                  <th scope="col" key={label}>
                    {label}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>1</td>
              <td>{record.station_name}</td>
              <td className="numeric-cell">{trimDecimal(record.total_kwh)}</td>
              <td className="numeric-cell">{record.base_amount}</td>
              <td className="numeric-cell">{record.adjusted_amount}</td>
              <td>
                <div className="row-links">
                  {canOrders && (
                    <RowLink onClick={() => setShowOrders(true)}>订单明细</RowLink>
                  )}
                  <RowLink disabled={busy} onClick={onOpenApplication}>
                    查看申请核算依据
                  </RowLink>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {showOrders && (
        <div className="modal-backdrop" role="presentation">
          <div
            className="modal registration-dialog review-dialog wide ledger-orders"
            role="dialog"
            aria-modal="true"
            aria-label="订单明细"
          >
            <div className="ledger-orders-head">
              <h3>订单明细</h3>
              <button
                type="button"
                className="outline"
                aria-label="关闭订单明细"
                onClick={() => setShowOrders(false)}
              >
                ×
              </button>
            </div>
            <TableToolbar>
              {canExport && canExportOrders && (
                <button
                  type="button"
                  className="outline"
                  aria-label="导出参考订单"
                  disabled={exporting || loading || !orders}
                  onClick={() => void download(true)}
                >
                  导出
                </button>
              )}
              <span className="muted">
                {orders?.notice ??
                  "按场站和核算周期查询源报订单，仅供核对。当前无补贴与订单的逐笔关联。"}
              </span>
            </TableToolbar>
            {exportError && (
              <p className="error" role="alert">
                {exportError}
              </p>
            )}
            {loading && !orders && (
              <p className="empty" role="status">
                正在读取订单…
              </p>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {orders && (
              <>
                {orders.items.length ? (
                  <div className="table-wrap" role="region" aria-label="参考订单列表，可横向滚动" tabIndex={0}>
                    <table className="aligned-records">
                      <thead>
                        <tr>
                          {["序号", "订单号", "充电量（度）", "电站名称", "终端编码"].map((label) => (
                            <th scope="col" key={label}>
                              {label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {orders.items.map((order, index) => (
                          <tr key={order.id}>
                            <td>{(orders.page - 1) * orders.page_size + index + 1}</td>
                            <td className="cell-meta">
                              {order.external_id}
                              <small>
                                {order.source} · {order.is_demo ? "演示" : "源报"} ·{" "}
                                {orderStatus[order.status] ?? "未知"}
                              </small>
                            </td>
                            <td className="numeric-cell">{trimDecimal(order.kwh) ?? "未上报"}</td>
                            <td>{order.station_name}</td>
                            <td>{order.connector_external_id ?? "未上报"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="empty">该场站在此核算周期内暂无源报订单</p>
                )}
                <Pager
                  page={orders.page}
                  pageSize={orders.page_size}
                  total={orders.total}
                  busy={loading}
                  onPage={setPage}
                  prevLabel="订单上一页"
                  nextLabel="订单下一页"
                />
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

const orderStatus: Record<string, string> = {
  unknown: "未知",
  charging: "充电中",
  completed: "已完成",
  interrupted: "已中断",
  cancelled: "已取消",
};
