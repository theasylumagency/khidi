"use client";
import type { ReactNode } from "react";

/** A filter select that applies itself: changing the value submits its GET form. */
export function AutoSubmitSelect({ name, label, defaultValue, children }: { name: string; label: string; defaultValue: string; children: ReactNode }) {
  return <label className="k-field">{label}
    <select className="k-select" name={name} defaultValue={defaultValue} onChange={(event) => event.currentTarget.form?.requestSubmit()}>{children}</select>
  </label>;
}
