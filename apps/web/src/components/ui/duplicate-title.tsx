"use client";

import { useEffect } from "react";

/**
 * MASTER 4.2: a card title that only repeats the page H1 is not shown again. The heading
 * stays in the accessibility tree (screen readers and keyboard focus still reach it); it is
 * only hidden visually through `data-duplicate-title`.
 */
export function DuplicateTitleMarker({ scope = "main.content" }: { scope?: string }) {
  useEffect(() => {
    const root = document.querySelector(scope);
    if (!root) return;
    let frame = 0;
    const mark = () => {
      frame = 0;
      const title = root.querySelector("h1")?.textContent?.trim();
      for (const heading of root.querySelectorAll<HTMLElement>(".panel-title > :is(h2, h3)")) {
        const duplicate = Boolean(title) && heading.textContent?.trim() === title;
        if (duplicate) heading.dataset.duplicateTitle = "";
        else delete heading.dataset.duplicateTitle;
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(mark);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    mark();
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scope]);
  return null;
}
