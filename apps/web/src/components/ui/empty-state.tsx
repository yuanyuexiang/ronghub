import { Inbox, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/** Empty result: icon + one-line reason + optional next step (MASTER 5.13). */
export function EmptyState({
  icon: Icon = Inbox,
  children,
  action,
}: {
  icon?: LucideIcon;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <Icon size={32} strokeWidth={1.5} aria-hidden="true" />
      <p>{children}</p>
      {action}
    </div>
  );
}
