import type { ReactNode } from "react";

export interface ChecklistItem { key: string; label: ReactNode; done: boolean; href?: string }
/** A readiness list: done items are ticked, open items carry an optional link to where they are fixed. */
export function ReadinessChecklist({ items, summary }: { items: ChecklistItem[]; summary?: ReactNode }) {
  const done = items.filter((item) => item.done).length;
  return <div className="k-checklist">
    <div className="k-checklist-head">
      <span className="k-progress" aria-hidden="true"><span style={{ width: `${items.length ? (done / items.length) * 100 : 100}%` }} /></span>
      <span className="k-muted">{summary ?? `${done}/${items.length}`}</span>
    </div>
    <ul>{items.map((item) => <li key={item.key} data-done={item.done || undefined}>
      <span className="k-check" aria-hidden="true">{item.done ? "✓" : ""}</span>
      {item.href && !item.done ? <a href={item.href}>{item.label}</a> : <span>{item.label}</span>}
    </li>)}</ul>
  </div>;
}
