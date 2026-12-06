import type { ReactNode } from "react";

/** The five semantic colours of MASTER 3.1; every status maps to one of them. */
export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";

/** Older pages pass the legacy colour names; this keeps their meaning in one place. */
const LEGACY_TONES: Record<string, StatusTone> = {
  green: "success",
  amber: "warning",
  yellow: "warning",
  red: "danger",
  blue: "info",
  grey: "neutral",
  muted: "neutral",
};

export function toneOf(name: string | null | undefined): StatusTone {
  if (!name) return "neutral";
  return (LEGACY_TONES[name] ?? (name as StatusTone)) || "neutral";
}

/** A status label: dot + text on a tinted ground (MASTER 5.4). The text carries the meaning. */
export function StatusTag({
  tone,
  children,
  title,
}: {
  tone: StatusTone | keyof typeof LEGACY_TONES;
  children: ReactNode;
  title?: string;
}) {
  return (
    <span className="status-tag" data-tone={toneOf(tone)} title={title}>
      {children}
    </span>
  );
}
