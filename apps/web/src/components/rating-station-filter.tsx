"use client";

import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { typedApi, type ApiSchemas } from "../lib/typed-api";

type Option = ApiSchemas["RatingStationSuggestion"];

export type RatingStationFilter = { q: string; stationId?: number };

export function RatingStationField({
  ariaLabel,
  label = "场站名称",
  view,
  value,
  onChange,
}: {
  ariaLabel: string;
  label?: string;
  view: "process" | "publications" | "stations";
  value: RatingStationFilter;
  onChange: (value: RatingStationFilter) => void;
}) {
  const id = useId();
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [composing, setComposing] = useState(false);
  const [active, setActive] = useState(-1);
  const [result, setResult] = useState<{
    term: string;
    items: Option[];
    failed: boolean;
  } | null>(null);
  const term = value.q.trim();
  const open =
    focused && !dismissed && !composing && !value.stationId && Boolean(term);
  const matches = result?.term === term ? result : null;
  const items = matches?.items ?? [];
  const highlighted = active >= 0 ? items[active] : undefined;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const request = { signal: controller.signal, cache: "no-store" as const };
        const items = view === "stations"
          ? (await typedApi.GET("/api/v1/map/stations", {
              ...request,
              params: { query: { q: term, location: "all", page_size: 8 } },
            })).data?.items
          : (await typedApi.GET("/api/v1/ratings/station-suggestions", {
              ...request,
              params: { query: { q: term, view } },
            })).data;
        if (!controller.signal.aborted) {
          setResult({ term, items: items ?? [], failed: !items });
        }
      } catch {
        if (!controller.signal.aborted) {
          setResult({ term, items: [], failed: true });
        }
      }
    }, 240);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, term, view]);

  function choose(option: Option) {
    setDismissed(true);
    setActive(-1);
    onChange({ q: option.name, stationId: option.id });
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      setDismissed(true);
      setActive(-1);
    } else if (event.key === "Enter" && open && highlighted) {
      event.preventDefault();
      choose(highlighted);
    } else if (
      (event.key === "ArrowDown" || event.key === "ArrowUp") &&
      term &&
      !value.stationId
    ) {
      event.preventDefault();
      setDismissed(false);
      if (items.length) {
        setActive((index) =>
          event.key === "ArrowDown"
            ? Math.min(index + 1, items.length - 1)
            : index <= 0
              ? items.length - 1
              : index - 1,
        );
      }
    } else if (event.key === "Enter") {
      setDismissed(true);
    }
  }

  return (
    <div className="rating-station-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        role="combobox"
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? `${id}-options` : undefined}
        aria-activedescendant={
          open && highlighted ? `${id}-station-${highlighted.id}` : undefined
        }
        maxLength={view === "publications" ? 100 : 150}
        placeholder={`请输入${label}`}
        autoComplete="off"
        value={value.q}
        onChange={(event) => {
          setActive(-1);
          setDismissed(false);
          onChange({ q: event.target.value });
        }}
        onFocus={() => {
          setFocused(true);
          setDismissed(false);
        }}
        onBlur={() => {
          setFocused(false);
          setActive(-1);
        }}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        onKeyDown={handleKey}
      />
      {open && (
        <div className="rating-station-suggestions">
          <ul id={`${id}-options`} role="listbox" aria-label="匹配场站">
            {items.map((option, index) => (
              <li
                id={`${id}-station-${option.id}`}
                key={option.id}
                role="option"
                aria-selected={active === index}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => choose(option)}
              >
                <strong>{option.name}</strong>
                <small>{option.operator_name}</small>
              </li>
            ))}
          </ul>
          {!items.length && (
            <p role="status">
              {!matches
                ? "正在查找场站…"
                : matches.failed
                  ? "场站联想暂不可用，可直接查询"
                  : "暂无匹配场站"}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
