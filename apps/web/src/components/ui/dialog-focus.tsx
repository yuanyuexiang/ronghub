"use client";

import { useEffect } from "react";

/**
 * Keyboard behaviour shared by every modal dialog (MASTER 5.10 and 7), without changing
 * how each dialog renders:
 * - when a dialog opens and its own code has not placed focus inside, focus moves to its
 *   first field (or first button);
 * - Tab and Shift+Tab stay inside the topmost dialog;
 * - Esc presses the dialog's own 取消 button or icon-only 关闭 button when it has one;
 * - when the dialog closes and focus has been lost, it returns to the control that opened it.
 */
const DIALOG = '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]';
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function visible(el: Element) {
  return el instanceof HTMLElement && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
}

function topmostDialog(): HTMLElement | null {
  const open = [...document.querySelectorAll<HTMLElement>(DIALOG)].filter(visible);
  return open.length ? open[open.length - 1] : null;
}

function focusables(dialog: HTMLElement) {
  return [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
}

/** The dialog's dismiss control: a 取消 button, or an icon-only button labelled 关闭…. */
function closeButton(dialog: HTMLElement): HTMLButtonElement | null {
  for (const button of dialog.querySelectorAll<HTMLButtonElement>("button:not([disabled])")) {
    const text = (button.textContent ?? "").trim();
    const label = button.getAttribute("aria-label") ?? "";
    if (text === "取消") return button;
    if (label.startsWith("关闭") && !/[\p{L}\p{N}]/u.test(text)) return button;
  }
  return null;
}

export function DialogFocus() {
  useEffect(() => {
    const openers = new WeakMap<HTMLElement, HTMLElement>();
    const known = new Set<HTMLElement>();

    const sync = () => {
      const current = new Set([...document.querySelectorAll<HTMLElement>(DIALOG)]);
      for (const dialog of current) {
        if (known.has(dialog)) continue;
        known.add(dialog);
        const opener = document.activeElement;
        if (opener instanceof HTMLElement && !dialog.contains(opener)) openers.set(dialog, opener);
        // Let the dialog's own effects run first; only step in when focus stayed outside.
        requestAnimationFrame(() => {
          if (!dialog.isConnected || dialog.contains(document.activeElement)) return;
          const items = focusables(dialog);
          const field = items.find((el) => el.matches("input, select, textarea"));
          (field ?? items[0] ?? dialog).focus({ preventScroll: true });
        });
      }
      for (const dialog of [...known]) {
        if (current.has(dialog) && dialog.isConnected) continue;
        known.delete(dialog);
        const opener = openers.get(dialog);
        requestAnimationFrame(() => {
          const lost = !document.activeElement || document.activeElement === document.body;
          if (lost && opener?.isConnected) opener.focus({ preventScroll: true });
        });
      }
    };

    const onKey = (event: KeyboardEvent) => {
      const dialog = topmostDialog();
      if (!dialog || event.defaultPrevented) return;
      if (event.key === "Escape") {
        // An open list inside the dialog closes first.
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('[aria-expanded="true"], [role="listbox"], [role="menu"]')) return;
        const close = closeButton(dialog);
        if (close) {
          event.preventDefault();
          close.click();
        }
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables(dialog);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    const observer = new MutationObserver(sync);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["role", "aria-modal", "hidden"] });
    document.addEventListener("keydown", onKey);
    sync();
    return () => {
      observer.disconnect();
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  return null;
}
