import type { ReactNode } from "react";

export type Tone = "neutral" | "ok" | "warn" | "danger" | "info";
export function StatusBadge({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={["k-badge", tone === "neutral" ? "" : `k-badge--${tone}`, className ?? ""].filter(Boolean).join(" ")}>{children}</span>;
}
