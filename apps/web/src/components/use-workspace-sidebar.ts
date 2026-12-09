"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const desktopViewport = "(min-width: 1024px)";
const preferenceKey = "ronghub.sidebar.collapsed";

export function useWorkspaceSidebar() {
  const [desktop, setDesktop] = useState(false);
  const [compact, setCompact] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const sidebar = useRef<HTMLElement>(null);
  const drawerToggle = useRef<HTMLButtonElement>(null);
  const pageTitle = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const viewport = window.matchMedia(desktopViewport);
    function update() {
      setDesktop(viewport.matches);
      if (viewport.matches) setDrawerOpen(false);
    }
    update();
    viewport.addEventListener("change", update);
    try {
      setCompact(window.localStorage.getItem(preferenceKey) === "true");
    } catch {
      // The preference still works in memory when storage is unavailable.
    }
    return () => viewport.removeEventListener("change", update);
  }, []);

  const setCollapsed = (value: boolean) => {
    setCompact(value);
    try {
      window.localStorage.setItem(preferenceKey, String(value));
    } catch {
      // Storage is optional.
    }
  };
  const closeDrawer = useCallback((focus?: "toggle" | "page") => {
    setDrawerOpen(false);
    if (focus) {
      requestAnimationFrame(() => {
        (focus === "toggle" ? drawerToggle.current : pageTitle.current)?.focus({
          preventScroll: true,
        });
      });
    }
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    const initialFocus = requestAnimationFrame(() => {
      sidebar.current
        ?.querySelector<HTMLButtonElement>(".module-navigation button")
        ?.focus();
    });
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeDrawer("toggle");
    };
    const leave = (event: FocusEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !sidebar.current?.contains(target) &&
        !drawerToggle.current?.contains(target)
      ) {
        closeDrawer();
      }
    };
    document.addEventListener("keydown", escape, true);
    document.addEventListener("focusin", leave);
    return () => {
      cancelAnimationFrame(initialFocus);
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("focusin", leave);
    };
  }, [drawerOpen, closeDrawer]);

  return {
    collapsed: desktop && compact,
    drawerOpen,
    drawerToggle,
    pageTitle,
    sidebar,
    setCollapsed,
    toggleDrawer: () => {
      if (drawerOpen) closeDrawer("toggle");
      else setDrawerOpen(true);
    },
    closeDrawer,
  };
}
