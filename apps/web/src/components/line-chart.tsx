"use client";

import { Inbox } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

/** Categorical slots 1–3 of the validated reference palette (light mode). */
export const SERIES_COLORS = ["#257de0", "#f47230", "#00b894"];

export type LineSeries = { name: string; values: (number | null)[] };

function niceMax(value: number) {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((n) => n * power >= value / 4) ?? 10;
  return Math.ceil(value / (step * power)) * step * power;
}

const format = (value: number, unit: string) =>
  `${value.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}${unit ? ` ${unit}` : ""}`;

/**
 * Single-axis line chart: 2px lines, 8px ringed markers, recessive grid, legend for
 * two or more series, crosshair tooltip on hover, and a screen-reader table.
 * Missing values break the line rather than dropping to zero.
 */
export function LineChart({
  labels,
  series,
  unit = "",
  label,
  height = 220,
  max,
}: {
  labels: string[];
  series: LineSeries[];
  unit?: string;
  label: string;
  height?: number;
  max?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  // Draw at the container's own width so axis text keeps its size on wide cards.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = (size: number) => {
      const next = Math.round(size);
      if (next > 0) setWidth(next);
    };
    measure(element.clientWidth);
    const observer = new ResizeObserver(([entry]) =>
      measure(entry.contentRect.width),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const pad = { top: 14, right: 16, bottom: 28, left: 48 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const { bottom, top } = useMemo(() => {
    const values = series.flatMap((s) =>
      s.values.filter((v): v is number => v != null),
    );
    const lowest = Math.min(0, ...values);
    const highest = Math.max(0, ...values);
    return {
      bottom: lowest < 0 ? -niceMax(-lowest) : 0,
      top: max ?? (lowest < 0 && highest === 0 ? 0 : niceMax(highest)),
    };
  }, [series, max]);
  const x = (i: number) =>
    pad.left +
    (labels.length <= 1 ? plotW / 2 : (i * plotW) / (labels.length - 1));
  const y = (v: number) =>
    pad.top + plotH - ((v - bottom) / (top - bottom)) * plotH;
  const [hover, setHover] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const ticks = [
    ...new Set(
      [0, 0.25, 0.5, 0.75, 1]
        .map((fraction) => bottom + fraction * (top - bottom))
        .concat(0),
    ),
  ];
  const labelCount = Math.min(
    labels.length,
    Math.max(2, Math.floor(plotW / 72)),
  );
  const labelled = new Set(
    Array.from({ length: labelCount }, (_, index) =>
      labelCount > 1
        ? Math.round((index * (labels.length - 1)) / (labelCount - 1))
        : 0,
    ),
  );
  const activeIndex = hover !== null && hover < labels.length ? hover : null;
  const empty = series.every((s) => s.values.every((v) => v == null));
  return (
    <figure className="line-chart" aria-label={label}>
      {series.length > 1 && (
        <div className="line-chart-legend" aria-hidden>
          {series.map((s, i) => (
            <span key={s.name}>
              <i
                style={{ background: SERIES_COLORS[i % SERIES_COLORS.length] }}
              />
              {s.name}
            </span>
          ))}
        </div>
      )}
      <div className="line-chart-plot" ref={box} hidden={empty}>
        <svg
          ref={svg}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={label}
          onMouseLeave={() => setHover(null)}
          onMouseMove={(event) => {
            const box = svg.current?.getBoundingClientRect();
            if (!box || !labels.length) return;
            const px = ((event.clientX - box.left) / box.width) * width;
            const step =
              labels.length <= 1 ? plotW : plotW / (labels.length - 1);
            const index = Math.round((px - pad.left) / step);
            setHover(Math.max(0, Math.min(labels.length - 1, index)));
          }}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={y(t)}
                y2={y(t)}
                style={{
                  stroke:
                    t === 0
                      ? "var(--color-border-strong)"
                      : "var(--color-border-subtle)",
                }}
                strokeWidth={1}
              />
              <text
                x={pad.left - 8}
                y={y(t) + 4}
                textAnchor="end"
                className="axis"
              >
                {t.toLocaleString("zh-CN", { maximumFractionDigits: 1 })}
              </text>
            </g>
          ))}
          {labels.map(
            (text, i) =>
              labelled.has(i) && (
                <text
                  key={text + i}
                  x={x(i)}
                  y={height - 8}
                  textAnchor="middle"
                  className="axis"
                >
                  {text}
                </text>
              ),
          )}
          {activeIndex !== null && (
            <line
              x1={x(activeIndex)}
              x2={x(activeIndex)}
              y1={pad.top}
              y2={pad.top + plotH}
              style={{ stroke: "var(--color-border-strong)" }}
              strokeDasharray="3 3"
            />
          )}
          {series.map((s, si) => {
            const color = SERIES_COLORS[si % SERIES_COLORS.length];
            const segments: string[] = [];
            let current = "";
            s.values.forEach((v, i) => {
              if (v == null) {
                if (current) segments.push(current);
                current = "";
              } else current += `${current ? "L" : "M"}${x(i)},${y(v)}`;
            });
            if (current) segments.push(current);
            return (
              <g key={s.name}>
                {segments.map((d) => (
                  <path
                    key={d}
                    d={d}
                    fill="none"
                    stroke={color}
                    strokeWidth={2}
                  />
                ))}
                {s.values.map((v, i) =>
                  v == null ? null : (
                    <circle
                      key={i}
                      cx={x(i)}
                      cy={y(v)}
                      r={activeIndex === i ? 5 : 4}
                      fill={color}
                      style={{ stroke: "var(--color-surface)" }}
                      strokeWidth={2}
                    />
                  ),
                )}
              </g>
            );
          })}
        </svg>
        {activeIndex !== null && !empty && (
          <div
            className="line-chart-tip"
            style={{
              left: `${(x(activeIndex) / width) * 100}%`,
              transform:
                x(activeIndex) > width / 2 ? "translateX(-100%)" : undefined,
            }}
            role="status"
          >
            <b>{labels[activeIndex]}</b>
            {series.map((s, i) => (
              <span key={s.name}>
                <i
                  style={{
                    background: SERIES_COLORS[i % SERIES_COLORS.length],
                  }}
                />
                {s.name}：
                {s.values[activeIndex] == null
                  ? "无数据"
                  : format(s.values[activeIndex] as number, unit)}
              </span>
            ))}
          </div>
        )}
      </div>
      {empty && (
        <div className="chart-empty line-chart-empty">
          <Inbox size={28} strokeWidth={1.5} aria-hidden="true" />
          <p>暂无数据</p>
        </div>
      )}
      <table className="sr-only">
        <caption>{label}</caption>
        <thead>
          <tr>
            <th>区间</th>
            {series.map((s) => (
              <th key={s.name}>{s.name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {labels.map((text, i) => (
            <tr key={text + i}>
              <td>{text}</td>
              {series.map((s) => (
                <td key={s.name}>
                  {s.values[i] == null
                    ? "无数据"
                    : format(s.values[i] as number, unit)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
