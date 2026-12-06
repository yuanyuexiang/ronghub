"use client";
import { useEffect, useState } from "react";
import { typedApi, apiError } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";

type Option = { id: number; name: string };
const PAGE = 100;
const MAX_PAGES = 20;

/**
 * Prototype QRXEoBGmo *场站名称: a plain dropdown of the operator's own stations in the
 * given states (仅可选择已接入通过的场站), loaded page by page from the scoped list.
 */
export function StationSelect({
  label,
  value,
  onChange,
  status,
  initialOption,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  status: string;
  initialOption?: Option;
  disabled?: boolean;
}) {
  const [items, setItems] = useState<Option[]>(initialOption ? [initialOption] : []);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const revision = usePageRefresh();
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    (async () => {
      const found: Option[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const { data, error } = await typedApi.GET("/api/v1/stations", {
          params: { query: { status, page, page_size: PAGE } },
          signal: controller.signal,
          cache: "no-store",
        });
        if (!data) throw new Error(apiError(error, "场站读取失败"));
        found.push(...data.items.map((item) => ({ id: item.id, name: item.name })));
        if (page * PAGE >= data.total) break;
      }
      if (controller.signal.aborted) return;
      if (initialOption && !found.some((item) => item.id === initialOption.id))
        found.unshift(initialOption);
      setItems(found);
    })()
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "场站读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // initialOption only seeds the list; reloading on its identity would refetch needlessly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, revision]);
  return (
    <label className="station-select">
      <span className="required">场站名称</span>
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{loading ? "正在读取场站…" : "请选择场站名称"}</option>
        {items.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
      {error && (
        <small className="error" role="alert">
          {error}
        </small>
      )}
      {!loading && !error && !items.length && <small className="muted">暂无已接入通过的场站</small>}
    </label>
  );
}
