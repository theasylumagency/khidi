"use client";
import { useId, useRef, useState } from "react";

/** Drag-and-drop or click-to-choose file field with Georgian wording instead of the browser's English control. */
export function FileDrop({ accept, label, hint, chooseLabel, onFile, disabled }: {
  accept: string; label: string; hint: string; chooseLabel: string; onFile: (file: File | null) => void; disabled?: boolean;
}) {
  const id = useId(), input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(""), [over, setOver] = useState(false);
  const pick = (file: File | null) => { setName(file?.name ?? ""); onFile(file); };
  return <div className={over ? "k-drop is-over" : "k-drop"} aria-disabled={disabled || undefined}
    onDragOver={(event) => { event.preventDefault(); if (!disabled) setOver(true); }} onDragLeave={() => setOver(false)}
    onDrop={(event) => { event.preventDefault(); setOver(false); if (!disabled) pick(event.dataTransfer.files[0] ?? null); }}>
    <label htmlFor={id}><strong>{label}</strong><span className="k-muted">{name || hint}</span></label>
    <input ref={input} id={id} type="file" accept={accept} disabled={disabled} className="hub-visually-hidden" onChange={(event) => pick(event.target.files?.[0] ?? null)} />
    <button type="button" className="k-btn k-btn--secondary k-btn--sm" disabled={disabled} onClick={() => input.current?.click()}>{chooseLabel}</button>
  </div>;
}
