import type { ReactNode } from "react";

export function EmptyState({ title, children, action }: { title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return <div className="k-empty">
    <strong>{title}</strong>
    {children ? <p>{children}</p> : null}
    {action ? <div className="k-actions">{action}</div> : null}
  </div>;
}
