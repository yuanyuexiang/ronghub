"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEventHandler, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Star } from "lucide-react";
import { typedApi } from "../lib/typed-api";

/**
 * Shared list scaffolding: common filters, optional advanced filters,
 * table actions and pagination with the applied result count.
 */
const FOLD_KEY = "ronghub.query.folded";

export function QueryBar({
  children,
  more,
  busy = false,
  onSearch,
  onReset,
  label = "查询条件",
  searchLabel,
  resetLabel,
  moreLabel,
  collapseLabel = "收起",
  rememberFold = true,
  collapsible = true,
}: {
  children: ReactNode;
  /** Conditions beyond the prototype's; folded away by 隐藏. */
  more?: ReactNode;
  busy?: boolean;
  onSearch: () => void;
  onReset?: () => void;
  label?: string;
  searchLabel?: string;
  resetLabel?: string;
  moreLabel?: string;
  collapseLabel?: string;
  rememberFold?: boolean;
  collapsible?: boolean;
}) {
  // Only advanced filters share a browser preference. Collapsing an entire
  // query bar applies to that view so other lists still open with their filters visible.
  const rememberAdvancedFold = rememberFold && collapsible && Boolean(more);
  const fieldsId = useId();
  const [choice, setChoice] = useState<boolean | null>(null);
  const invalidField = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!rememberAdvancedFold) return;
    try {
      const saved = window.localStorage.getItem(FOLD_KEY);
      if (saved !== null) setChoice(saved === "1");
    } catch {
      // Storage may be unavailable; keep the default.
    }
  }, [rememberAdvancedFold]);
  const folded = collapsible && (choice ?? Boolean(more));
  const setFolded = (next: boolean) => {
    setChoice(next);
    if (!rememberAdvancedFold) return;
    try {
      window.localStorage.setItem(FOLD_KEY, next ? "1" : "0");
    } catch {
      // Ignore: the choice still applies to this list.
    }
  };
  return (
    <form
      className="query-bar"
      aria-label={label}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        onSearch();
      }}
      onInvalid={(event) => {
        if (!folded || more) return;
        event.preventDefault();
        setFolded(false);
        const field = event.target;
        if (field instanceof HTMLInputElement && invalidField.current === null) {
          invalidField.current = field;
          requestAnimationFrame(() => {
            invalidField.current = null;
            field.focus();
            field.reportValidity();
          });
        }
      }}
    >
      <div className="query-fields" id={collapsible && !more ? fieldsId : undefined} hidden={folded && !more}>
        {children}
      </div>
      <div className="query-actions">
        {collapsible && (
          <button
            type="button"
            className="outline query-toggle"
            aria-controls={fieldsId}
            aria-expanded={!folded}
            onClick={() => setFolded(!folded)}
          >
            {moreLabel ?? (more ? "更多筛选" : folded ? "展开" : collapseLabel)}
          </button>
        )}
        <button className="primary" disabled={busy} aria-label={searchLabel}>
          查询
        </button>
        {onReset && (
          <button
            type="button"
            className="outline"
            disabled={busy}
            aria-label={resetLabel}
            onClick={onReset}
          >
            重置
          </button>
        )}
      </div>
      {more && (
        <div className="query-fields query-advanced-fields" id={fieldsId} hidden={folded}>
          {!folded && more}
        </div>
      )}
    </form>
  );
}

export function TableToolbar({ children }: { children: ReactNode }) {
  return <div className="table-toolbar">{children}</div>;
}

/** Page numbers around the current page, with gaps marked by null. */
function pageWindow(page: number, last: number): (number | null)[] {
  if (last <= 7) return Array.from({ length: last }, (_, i) => i + 1);
  const pages = new Set([1, last, page - 1, page, page + 1]);
  if (page <= 4) [2, 3, 4, 5].forEach((p) => pages.add(p));
  if (page >= last - 3)
    [last - 4, last - 3, last - 2, last - 1].forEach((p) => pages.add(p));
  const sorted = [...pages].filter((p) => p >= 1 && p <= last).sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((p, i) => {
    if (i && p - sorted[i - 1] > 1) out.push(null);
    out.push(p);
  });
  return out;
}

export function Pager({
  page,
  pageSize,
  total,
  busy = false,
  onPage,
  onPageSize,
  showTotal = true,
  prevLabel = "上一页",
  nextLabel = "下一页",
  sizes = [10, 40, 100],
  label = "分页",
  unit = "条",
  compact = false,
}: {
  page: number;
  pageSize: number;
  total: number;
  busy?: boolean;
  onPage: (page: number) => void;
  onPageSize?: (size: number) => void;
  showTotal?: boolean;
  prevLabel?: string;
  nextLabel?: string;
  sizes?: number[];
  /** Accessible name of the pager; give each pager on a screen its own. */
  label?: string;
  /** Counting word after the total, e.g. 组 or 个区间. */
  unit?: string;
  compact?: boolean;
}) {
  const last = Math.max(1, Math.ceil(total / pageSize));
  const [jump, setJump] = useState("");
  const jumpForm = (
    <form
      className="pager-jump"
      onSubmit={(event) => {
        event.preventDefault();
        const target = Number(jump);
        if (!busy && Number.isInteger(target) && target >= 1 && target <= last) {
          onPage(target);
          setJump("");
        }
      }}
    >
      {!compact && "前往"}
      <input
        aria-label="跳转页码"
        type="number"
        min={1}
        max={last}
        value={jump}
        placeholder={String(page)}
        disabled={compact && busy}
        onChange={(event) => setJump(event.target.value)}
      />
      {compact ? (
        <>
          <span aria-label={`共 ${last} 页`}>/ {last}</span>
          <button type="submit" className="pager-jump-submit" disabled={busy || !jump}>
            跳转
          </button>
        </>
      ) : "页"}
    </form>
  );
  const steps = (
    <>
      <button
        type="button"
        className="pager-step"
        aria-label={prevLabel}
        disabled={busy || page <= 1}
        onClick={() => onPage(page - 1)}
      >
        {compact ? <ChevronLeft size={16} aria-hidden /> : "‹"}
      </button>
      {compact && last > 3 ? jumpForm : pageWindow(page, last).map((p, i) =>
        p === null ? (
          <span key={`gap-${i}`} className="pager-gap" aria-hidden>
            …
          </span>
        ) : (
          <button
            type="button"
            key={p}
            className={p === page ? "pager-page current" : "pager-page"}
            aria-label={`第${p}页`}
            aria-current={p === page ? "page" : undefined}
            disabled={busy}
            onClick={() => p !== page && onPage(p)}
          >
            {p}
          </button>
        ),
      )}
      <button
        type="button"
        className="pager-step"
        aria-label={nextLabel}
        disabled={busy || page >= last}
        onClick={() => onPage(page + 1)}
      >
        {compact ? <ChevronRight size={16} aria-hidden /> : "›"}
      </button>
    </>
  );
  return (
    <nav className={compact ? "pager pager-compact" : "pager"} aria-label={label}>
      {showTotal && (
        <span className="pager-total" role="status">
          共 {total} {unit}
        </span>
      )}
      {onPageSize && (
        <select
          aria-label="每页条数"
          value={pageSize}
          disabled={busy}
          onChange={(event) => onPageSize(Number(event.target.value))}
        >
          {[...new Set([...sizes, pageSize])]
            .sort((a, b) => a - b)
            .map((size) => (
              <option key={size} value={size}>
                {size}条/页
              </option>
            ))}
        </select>
      )}
      {compact ? (
        last > 1 && <div className="pager-steps">{steps}</div>
      ) : (
        <>{steps}{jumpForm}</>
      )}
    </nav>
  );
}

/** Five star icons for a rated station (filled up to the rating), — when unrated. */
export function Stars({ value }: { value: number | null | undefined }) {
  if (value == null) return <span className="muted">—</span>;
  const n = Math.max(0, Math.min(5, Math.round(value)));
  return (
    <span className="stars star-rating" role="img" aria-label={`${n}星`} title={`${n}星`}>
      {Array.from({ length: 5 }, (_, i) => (
        <Star key={i} size={14} strokeWidth={1.75} aria-hidden="true" className={i < n ? "filled" : undefined} />
      ))}
    </span>
  );
}

/** Text-style row action, laid out inline inside `.row-links`. */
export function RowLink({
  children,
  onClick,
  disabled,
  title,
  danger,
  label,
}: {
  children: ReactNode;
  onClick: MouseEventHandler<HTMLButtonElement>;
  disabled?: boolean;
  title?: string;
  danger?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      className={danger ? "row-link danger" : "row-link"}
      disabled={disabled}
      title={title}
      aria-label={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** A prototype-style confirm dialog: 提示 + message + 取消 / 确认. */
export function ConfirmDialog({
  title = "提示",
  message,
  busy,
  onCancel,
  onConfirm,
  confirmLabel = "确认",
  confirmDisabled = false,
  children,
}: {
  title?: string;
  message: ReactNode;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel?: string;
  confirmDisabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="modal-backdrop" role="presentation">
      <div
        className="modal confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
      >
        <h3>{title}</h3>
        <p>{message}</p>
        {children}
        <div className="action-row">
          <button type="button" className="outline" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button type="button" className="primary" disabled={busy || confirmDisabled} onClick={onConfirm}>
            {busy ? "正在处理…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 场站名称「输入联想」: type to search authorized stations, pick from suggestions.
 * With `autoFirst`, the first authorized station is chosen when nothing is selected.
 */
export function StationSearch({
  label = "场站名称",
  ariaLabel,
  value,
  onSelect,
  autoFirst = false,
  requireSelection = false,
  preferred,
}: {
  label?: string;
  ariaLabel?: string;
  value: { id: number; name: string } | null;
  onSelect: (station: { id: number; name: string } | null) => void;
  autoFirst?: boolean;
  requireSelection?: boolean;
  preferred?: { id: number; name: string } | null;
}) {
  const [text, setText] = useState(value?.name ?? "");
  const [options, setOptions] = useState<{ id: number; name: string }[]>([]);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (requireSelection) {
      input.current?.setCustomValidity(text.trim() && text.trim() !== value?.name ? "请从候选列表选择场站" : "");
    }
  }, [requireSelection, text, value]);
  useEffect(() => setText(value?.name ?? ""), [value?.id, value?.name]);
  useEffect(() => {
    if (autoFirst && preferred && !value && !text.trim()) {
      onSelect(preferred);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      typedApi
        .GET("/api/v1/map/stations", {
          params: {
            query: {
              location: "all",
              page_size: 20,
              q: text.trim() || undefined,
              // The default pick should be a station that has operating data to show.
              status: autoFirst && !value && !text.trim() ? "operating" : undefined,
            },
          },
          signal: controller.signal,
          cache: "no-store",
        })
        .then(({ data }) => {
          if (controller.signal.aborted || !data) return;
          const found = data.items.map((item) => ({ id: item.id, name: item.name }));
          setOptions(found);
          const hit = found.find((option) => option.name === text.trim());
          if (hit && hit.id !== value?.id) onSelect(hit);
          if (autoFirst && !value && !text.trim() && found[0]) onSelect(found[0]);
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // onSelect is a caller callback; re-querying on its identity would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, autoFirst, preferred, value]);
  return (
    <label>
      {label}
      <input
        ref={input}
        required={requireSelection}
        aria-label={ariaLabel ?? label}
        list={listId}
        placeholder="输入联想"
        value={text}
        maxLength={150}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          const hit = options.find((option) => option.name === next);
          if (hit) onSelect(hit);
        }}
      />
      <datalist id={listId}>
        {options.map((option) => (
          <option key={option.id} value={option.name} />
        ))}
      </datalist>
    </label>
  );
}

/**
 * The prototype's multi-select dropdown. `value` is a comma list of the
 * selected option values in option order; empty means 全部.
 */
export function MultiSelect({
  label,
  options,
  value,
  onChange,
  disabledValues = [],
  ariaLabel,
}: {
  label: string;
  /** Accessible name when the visible label is too terse (e.g. 状态). */
  ariaLabel?: string;
  options: readonly (readonly [string, string])[];
  value: string;
  onChange: (next: string) => void;
  disabledValues?: readonly string[];
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // Fixed placement escapes the clipping of scrolling filter panels.
  const [place, setPlace] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const selected = value ? value.split(",") : [];
  const summary = selected.length
    ? options
        .filter(([key]) => selected.includes(key))
        .map(([, title]) => title)
        .join("、")
    : "全部";
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const measure = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const below = window.innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const up = below < 180 && above > below;
      setPlace({
        ...(up ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
        left: rect.left,
        width: rect.width,
        maxHeight: Math.max(120, Math.min(280, up ? above : below)),
      });
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open]);
  useEffect(() => {
    if (open && place) list.current?.querySelectorAll<HTMLElement>("[role=option]")[active]?.focus({ preventScroll: true });
  }, [open, active, place]);
  function toggle(key: string) {
    if (disabledValues.includes(key)) return;
    const next = selected.includes(key)
      ? selected.filter((item) => item !== key)
      : [...selected, key];
    onChange(
      options
        .map(([option]) => option)
        .filter((option) => next.includes(option))
        .join(","),
    );
  }
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  function onListKey(event: KeyboardEvent) {
    if (event.key === "Tab") {
      close();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(options.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      toggle(options[active][0]);
    }
  }
  return (
    <div className="multi-select" ref={root}>
      <span id={`${id}-label`} className="multi-select-label">
        {label}
      </span>
      <button
        ref={trigger}
        type="button"
        role="combobox"
        aria-labelledby={ariaLabel ? undefined : `${id}-label`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        title={summary}
        onClick={() => {
          setActive(0);
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            setActive(0);
            setOpen(true);
          }
        }}
      >
        <span>{summary}</span>
        {selected.length > 1 && <em>{selected.length}</em>}
      </button>
      {open && (
        <div
          ref={list}
          id={`${id}-list`}
          role="listbox"
          aria-multiselectable="true"
          aria-labelledby={ariaLabel ? undefined : `${id}-label`}
          aria-label={ariaLabel}
          className="multi-select-menu"
          style={place ? { position: "fixed", ...place } : { visibility: "hidden" }}
          onKeyDown={onListKey}
        >
          {options.map(([key, title], index) => {
            const disabled = disabledValues.includes(key);
            return (
              <div
                key={key}
                role="option"
                tabIndex={index === active ? 0 : -1}
                aria-selected={selected.includes(key)}
                aria-disabled={disabled || undefined}
                className={disabled ? "disabled" : undefined}
                onClick={() => {
                  setActive(index);
                  toggle(key);
                }}
              >
                <span className="multi-select-check" aria-hidden />
                {title}
              </div>
            );
          })}
          {selected.length > 0 && (
            <button type="button" className="multi-select-clear" onClick={() => onChange("")}>
              清空已选
            </button>
          )}
        </div>
      )}
    </div>
  );
}
