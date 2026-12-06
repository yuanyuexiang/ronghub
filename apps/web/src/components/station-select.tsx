"use client";
import { useEffect, useState } from "react";
import { typedApi, apiError } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";

type Option = { id: number; name: string };
const PAGE = 100;

/**
 * Plain station dropdown for prototype fields that list authorized stations.
 * Load the options across API pages without exposing pagination in the field.
 */
export function StationSelect({
  label,
  value,
  onChange,
  status,
  initialOption,
  disabled = false,
  allowAll = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  status?: string;
  initialOption?: Option;
  disabled?: boolean;
  allowAll?: boolean;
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
      const found = new Map<number, Option>();
      let lastPage = 1;
      for (let page = 1; page <= lastPage; page += 1) {
        const { data, error } = await typedApi.GET("/api/v1/stations", {
          params: { query: { status, page, page_size: PAGE } },
          signal: controller.signal,
          cache: "no-store",
        });
        if (!data) throw new Error(apiError(error, "场站读取失败"));
        if (page === 1) lastPage = Math.ceil(data.total / PAGE);
        for (const { id, name } of data.items) found.set(id, { id, name });
        if (!data.items.length) break;
      }
      if (controller.signal.aborted) return;
      setItems(initialOption && !found.has(initialOption.id)
        ? [initialOption, ...found.values()]
        : [...found.values()]);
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
      <span className={allowAll ? undefined : "required"}>
        {allowAll ? label : "场站名称"}
      </span>
      <select
        aria-label={label}
        value={value}
        disabled={disabled || (allowAll && loading)}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">
          {loading ? "正在读取场站…" : allowAll ? "全部授权场站" : "请选择场站名称"}
        </option>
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
      {!allowAll && !loading && !error && !items.length && (
        <small className="muted">暂无已接入通过的场站</small>
      )}
    </label>
  );
}
