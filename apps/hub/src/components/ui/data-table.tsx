import type { ReactNode } from "react";

/**
 * Scrollable table frame with a sticky header. Columns stay plain <th>/<td>
 * so server and client components can both render rows.
 */
export function DataTable({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return <div className="k-table-wrap" role="region" aria-label={label} tabIndex={0}>
    <table className={["k-table", className].filter(Boolean).join(" ")}>{children}</table>
  </div>;
}
export function EmptyRow({ colSpan, children }: { colSpan: number; children: ReactNode }) {
  return <tr><td colSpan={colSpan} className="k-empty-cell">{children}</td></tr>;
}
