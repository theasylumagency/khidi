import type { ReactNode } from "react";

/** Stays at the bottom of the viewport while there are unsaved changes. */
export function StickySaveBar({ label, summary, children }: { label: string; summary: ReactNode; children: ReactNode }) {
  return <div className="k-sticky-bar" role="region" aria-label={label}>
    <div>{summary}</div>
    <div className="k-actions">{children}</div>
  </div>;
}
