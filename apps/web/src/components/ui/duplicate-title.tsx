"use client";

import { useEffect } from "react";

/**
 * MASTER 4.2: card titles matching the workspace breadcrumb title stay
 * accessible through their heading semantics and are hidden visually.
 */
export function DuplicateTitleMarker({
  title,
  scope = "main.content",
}: {
  title: string;
  scope?: string;
}) {
  useEffect(() => {
    const root = document.querySelector(scope);
    if (!root) return;
    let frame = 0;
    const mark = () => {
      frame = 0;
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
  }, [scope, title]);
  return null;
}
