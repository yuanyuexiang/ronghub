"use client";

import { useState, type ReactNode } from "react";
import { apiError, typedApi } from "../lib/typed-api";
import { useCapability } from "./permissions";
import {
  businessDateParams,
  subsidyQueueParams,
  type QueueQuery,
} from "./business-queue";
import { TableToolbar } from "./list-kit";

export function BusinessExports({
  module,
  query,
  busy,
  children,
  processExport = true,
  exportStyle = "primary",
}: {
  module: "subsidy" | "ratings";
  query: QueueQuery;
  busy: boolean;
  /** Further toolbar buttons from the page (新增、批量审核…). */
  children?: ReactNode;
  /** Prototype dpEvVk54v offers one 导出 only. */
  processExport?: boolean;
  exportStyle?: "primary" | "outline";
}) {
  const allowed = useCapability(module + ".export");
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  if (!allowed) return children ? <TableToolbar>{children}</TableToolbar> : null;
  async function download(process: boolean) {
    setExporting(true);
    setError("");
    const path =
      module === "subsidy"
        ? process
          ? "/api/v1/subsidy/claims/process/export"
          : "/api/v1/subsidy/claims/export"
        : process
          ? "/api/v1/ratings/applications/process/export"
          : "/api/v1/ratings/applications/export";
    try {
      const { data, error } = await typedApi.GET(path, {
        parseAs: "blob",
        cache: "no-store",
        params: {
          query: {
            ...businessDateParams(query, module === "subsidy"),
            ...(module === "subsidy"
              ? subsidyQueueParams(query)
              : {
                  station_id: query.station_id
                    ? Number(query.station_id)
                    : undefined,
                }),
            q: query.q,
            status: query.status,
            record_id: query.record_id ? Number(query.record_id) : undefined,
            kind: module === "ratings" ? query.kind : undefined,
          },
        },
      });
      if (!data)
        throw new Error(apiError(error, "导出失败，请缩小查询范围后重试"));
      const url = URL.createObjectURL(data);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `ronghub-${module}-${process ? "process" : "applications"}.csv`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setError(error instanceof Error ? error.message : "导出失败");
    } finally {
      setExporting(false);
    }
  }
  return (
    <>
      <TableToolbar>
        <button
          className={exportStyle}
          aria-label="导出申请清单"
          title="导出已查询结果，最多 10,000 条"
          disabled={busy || exporting}
          onClick={() => void download(false)}
        >
          导出
        </button>
        {processExport && (
          <button
            className="outline"
            title="导出已查询记录的办理过程，最多 10,000 条"
            disabled={busy || exporting}
            onClick={() => void download(true)}
          >
            导出办理过程
          </button>
        )}
        {children}
      </TableToolbar>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
