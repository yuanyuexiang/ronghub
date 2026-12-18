"use client";

import { useEffect, useRef, type RefObject } from "react";
import type { AlertWorkspaceView } from "./workspace-navigation";

/** URLs identify modules only. Private records and unsaved form fields stay out of history. */
export function useWorkspaceRoute({
  identity,
  defaultModule = "工作台",
  tab,
  alertView,
  view,
  allowedViews,
  canManageAlertNotifications,
  allowed,
  guard,
  onRestore,
}: {
  identity: string | undefined;
  defaultModule?: string;
  tab: string;
  alertView: AlertWorkspaceView;
  view: string;
  allowedViews: RefObject<Record<string, string[]>>;
  canManageAlertNotifications: boolean;
  allowed: RefObject<string[]>;
  guard: RefObject<(() => boolean) | null>;
  onRestore: (tab: string, alertView: AlertWorkspaceView, view: string) => void;
}) {
  const ready = useRef(false);
  const restoring = useRef(false);
  const current = useRef({ tab, alertView, view });
  const restore = useRef(onRestore);
  restore.current = onRestore;
  current.current = { tab, alertView, view };
  useEffect(() => {
    if (identity === undefined) {
      ready.current = false;
      return;
    }
    const read = () => {
      const params = new URLSearchParams(window.location.search);
      const publicationModule = params.get("service") === "publications"
        ? allowed.current.find((module) => allowedViews.current[module]?.includes("publications"))
        : undefined;
      const requestedModule = params.get("module") ?? publicationModule ?? defaultModule;
      const legacyInterfaceReview = requestedModule === "接口接入审核";
      // Resolve bookmarks saved before the rating workspaces changed roles.
      const ratingModule = ["星级评价", "星级查看"].includes(requestedModule)
        ? allowed.current.find((module) => module === "星级评价" || module === "星级查看")
        : undefined;
      const requested = legacyInterfaceReview ? "数据同步" : (ratingModule ?? requestedModule);
      const target = allowed.current.includes(requested)
        ? requested
        : defaultModule;
      const rawView = params.get("alert");
      const alertModule = target === "告警中心" || target === "企业告警";
      const allowedSubview =
        rawView === "rules" ||
        rawView === "sources" ||
        (rawView === "notifications" && canManageAlertNotifications);
      const view: AlertWorkspaceView =
        alertModule && allowedSubview ? rawView : "events";
      const requestedView = legacyInterfaceReview
        ? "interfaces"
        : (params.get("view") ?? (target === publicationModule ? "publications" : ""));
      const workspaceView = allowedViews.current[target]?.includes(
        requestedView,
      )
        ? requestedView
        : "";
      return { tab: target, alertView: view, view: workspaceView };
    };
    const initial = read();
    const initialParams = new URLSearchParams({ module: initial.tab });
    if (initial.view) initialParams.set("view", initial.view);
    if (initial.alertView !== "events")
      initialParams.set("alert", initial.alertView);
    window.history.replaceState(null, "", `/?${initialParams}`);
    restoring.current = true;
    restore.current(initial.tab, initial.alertView, initial.view);
    ready.current = true;
    const pop = () => {
      const target = read();
      if (
        target.tab === current.current.tab &&
        target.alertView === current.current.alertView &&
        target.view === current.current.view
      )
        return;
      if (guard.current && !guard.current()) {
        const params = new URLSearchParams({ module: current.current.tab });
        if (current.current.view) params.set("view", current.current.view);
        if (current.current.alertView !== "events")
          params.set("alert", current.current.alertView);
        window.history.pushState(null, "", `/?${params}`);
        return;
      }
      restoring.current = true;
      restore.current(target.tab, target.alertView, target.view);
    };
    window.addEventListener("popstate", pop);
    return () => {
      ready.current = false;
      window.removeEventListener("popstate", pop);
    };
  }, [identity, allowed, guard, defaultModule, canManageAlertNotifications]);
  useEffect(() => {
    if (!ready.current || !allowed.current.includes(tab)) return;
    // The URL already selected a module; do not overwrite it with the initial render's default.
    if (restoring.current) {
      restoring.current = false;
      return;
    }
    const params = new URLSearchParams({ module: tab });
    if (view) params.set("view", view);
    if (["告警中心", "企业告警"].includes(tab) && alertView !== "events")
      params.set("alert", alertView);
    const next = `/?${params}`;
    if (window.location.pathname + window.location.search !== next)
      window.history.pushState(null, "", next);
  }, [identity, tab, alertView, view, allowed]);
}
