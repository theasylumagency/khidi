"use client";
import { useState } from "react";

const toIso = (text: string) => {
  const match = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(text.trim());
  if (!match) return "";
  const [, d, m, y] = match;
  const iso = `${y}-${m!.padStart(2, "0")}-${d!.padStart(2, "0")}`;
  const parsed = new Date(iso + "T00:00:00Z");
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso ? "" : iso;
};
const fromIso = (iso: string | undefined) => iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : "";

/**
 * Georgian day-first date entry (დდ.თთ.წწწწ) for GET filter forms.
 * The visible field is free text; a hidden field carries the ISO date the server expects.
 */
export function DateInput({ name, defaultValue, label, invalidLabel }: { name: string; defaultValue?: string; label: string; invalidLabel: string }) {
  const [text, setText] = useState(fromIso(defaultValue));
  const iso = toIso(text), invalid = text.trim() !== "" && !iso;
  return <label className="k-field">
    <span>{label}</span>
    <input className="k-input k-input--date" inputMode="numeric" placeholder="დდ.თთ.წწწწ" value={text} aria-invalid={invalid || undefined}
      onChange={(event) => setText(event.target.value)} />
    <input type="hidden" name={name} value={iso} disabled={!iso} />
    {invalid ? <span className="k-error">{invalidLabel}</span> : null}
  </label>;
}
