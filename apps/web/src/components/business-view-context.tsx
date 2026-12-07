"use client";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { InboxItem } from "./inbox-bell";
type InboxTarget = Pick<InboxItem, "target" | "record_id" | "task">;

const Context = createContext<{
  view: string;
  setView: (view: string) => void;
  sidebar: boolean;
  inboxTarget?: InboxTarget;
} | null>(null);
export function BusinessViewProvider({
  view,
  setView,
  sidebar,
  inboxTarget,
  children,
}: {
  view: string;
  setView: (view: string) => void;
  sidebar: boolean;
  inboxTarget?: InboxTarget;
  children: ReactNode;
}) {
  return (
    <Context.Provider value={{ view, setView, sidebar, inboxTarget }}>
      {children}
    </Context.Provider>
  );
}
export function useBusinessView(
  initial: string,
): [string, (value: string) => void] {
  const context = useContext(Context);
  const [local, setLocal] = useState(initial);
  return context
    ? [context.view || initial, context.setView]
    : [local, setLocal];
}
export function useSidebarViews() {
  return useContext(Context)?.sidebar ?? false;
}

export function useInboxTarget(
  kind: InboxTarget["target"],
  open: (id: number, task: boolean) => void,
) {
  const target = useContext(Context)?.inboxTarget;
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  useEffect(() => {
    if (target?.target === kind) openRef.current(target.record_id, target.task);
  }, [kind, target]);
}
