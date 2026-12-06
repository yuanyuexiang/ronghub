import { Inbox } from "lucide-react";

/** `value` sizes the bar; `display` (if given) is the exact text shown, e.g. a Decimal string. */
export type BarItem = { label: string; value: number | null; display?: string };

const format = (value: number, unit: string) =>
  `${value.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}${unit ? ` ${unit}` : ""}`;

/**
 * Ranked horizontal bars (MASTER 5.12): one measure, one axis starting at zero, each bar
 * labelled with its value so no tooltip is needed. Names that do not fit are truncated with
 * the full text as a tooltip. Missing values show 无数据 and no bar. It is an ordered list,
 * so screen readers read the ranking as text.
 */
export function BarChart({
  items,
  unit = "",
  label,
  limit = 10,
}: {
  items: BarItem[];
  unit?: string;
  label: string;
  limit?: number;
}) {
  const shown = items.slice(0, limit);
  const top = Math.max(0, ...shown.map((item) => item.value ?? 0));
  const empty = !shown.some((item) => item.value != null);
  return (
    <figure className="bar-chart" aria-label={label}>
      <figcaption>{label}</figcaption>
      {empty ? (
        <div className="chart-empty">
          <Inbox size={28} strokeWidth={1.5} aria-hidden="true" />
          <p>暂无数据</p>
        </div>
      ) : (
        <ol>
          {shown.map((item, index) => (
            <li key={`${item.label}-${index}`}>
              <span className="bar-chart-name" title={item.label}>
                {item.label}
              </span>
              <span className="bar-chart-track" aria-hidden="true">
                {item.value != null && top > 0 && (
                  <i style={{ width: `${Math.max(0.5, (item.value / top) * 100)}%` }} />
                )}
              </span>
              <span className="bar-chart-value">
                {item.value == null ? "无数据" : item.display ? `${item.display}${unit ? ` ${unit}` : ""}` : format(item.value, unit)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </figure>
  );
}
