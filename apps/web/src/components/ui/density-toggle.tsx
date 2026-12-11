"use client";

import { Rows3, Rows4 } from "lucide-react";
import { useEffect, useState } from "react";

const KEY = "ronghub.table.density";

/**
 * Table row height switch (MASTER 5.3): standard 44px rows by default, compact 36px on request.
 * The choice is kept per browser and applied through `data-density` on the document element.
 */
export function DensityToggle() {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    try {
      setCompact(window.localStorage.getItem(KEY) === "compact");
    } catch {
      // Storage may be unavailable; keep the standard density.
    }
  }, []);
  useEffect(() => {
    const { dataset } = document.documentElement;
    dataset.density = compact ? "compact" : "standard";
    return () => {
      delete dataset.density;
    };
  }, [compact]);
  return (
    <button
      type="button"
      className="icon-button"
      aria-label="紧凑表格"
      aria-pressed={compact}
      title={compact ? "表格行高：紧凑（36px），点击恢复标准" : "表格行高：标准（44px），点击切换为紧凑"}
      onClick={() => {
        const next = !compact;
        setCompact(next);
        try {
          window.localStorage.setItem(KEY, next ? "compact" : "standard");
        } catch {
          // Ignore: the choice still applies until the page reloads.
        }
      }}
    >
      {compact ? <Rows4 size={18} aria-hidden="true" /> : <Rows3 size={18} aria-hidden="true" />}
    </button>
  );
}
