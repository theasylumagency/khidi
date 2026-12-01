"use client";
import { useEffect, useRef, useState } from "react";
import { t } from "@khidi/i18n";
import { formatPrice } from "@khidi/pricing/format";

export interface PricePreviewRow {
  skuId: string; storefrontId: string; kind: "SET" | "WITHDRAWN"; basePriceMinor?: number; currency: "GEL";
  vatIncluded: boolean; expectedPriceId: string | null; previous: { kind: "SET" | "WITHDRAWN"; basePriceMinor: number | null } | null;
  deltaMinor: number | null; differenceRatio: number | null; largeChange: boolean; unchanged: boolean;
}
export function previewChanges(rows: PricePreviewRow[]) {
  return rows.map(({ skuId, storefrontId, kind, basePriceMinor, currency, vatIncluded, expectedPriceId }) =>
    ({ skuId, storefrontId, kind, basePriceMinor, currency, vatIncluded, expectedPriceId }));
}
export function formatPercent(ratio: number) {
  const value = ratio * 100;
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toLocaleString("ka-GE", { maximumFractionDigits: 1 })}%`;
}

function RowFlags({ row }: { row: PricePreviewRow }) {
  if (row.unchanged) return <span className="k-badge">{t("prices.flag_unchanged")}</span>;
  if (row.kind === "WITHDRAWN") return <span className="k-badge k-badge--danger">{t("prices.flag_withdraw")}</span>;
  return <>
    {row.previous?.kind !== "SET" ? <span className="k-badge k-badge--info">{t("prices.flag_first")}</span> : null}
    {row.largeChange ? <span className="k-badge k-badge--warn">{t("prices.flag_large")}</span> : null}
  </>;
}

/** Confirmation dialog shown before any price change is saved. */
export function PricePreview({ rows, names, busy, onCommit, onCancel }: {
  rows: PricePreviewRow[]; names: Record<string, string>; busy: boolean;
  onCommit: (reason: string | undefined, confirmLargeChanges: boolean) => void; onCancel: () => void;
}) {
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const large = rows.some((row) => row.largeChange);
  const needsReason = large || rows.some((row) => row.kind === "WITHDRAWN" && !row.unchanged);
  const changing = rows.filter((row) => !row.unchanged).length;
  const canSave = changing > 0 && (!needsReason || reason.trim().length > 0) && (!large || confirmed) && !busy;
  const latest = useRef({ busy, onCancel });
  latest.current = { busy, onCancel };
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !latest.current.busy) latest.current.onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return <div className="k-modal-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
    <section className="k-modal" role="dialog" aria-modal="true" aria-labelledby="price-preview-title">
      <header>
        <h2 id="price-preview-title">{t("prices.preview_title")}</h2>
        <p>{t("prices.preview_lead")}</p>
      </header>
      <div className="k-modal-body">
        <div className="k-table-wrap"><table className="k-table">
          <thead><tr><th scope="col">{t("prices.col.product")}</th><th scope="col" className="k-col-num">{t("prices.preview_before")}</th>
            <th scope="col" className="k-col-num">{t("prices.preview_after")}</th><th scope="col" className="k-col-num">{t("prices.preview_diff")}</th><th scope="col">{t("prices.preview_note")}</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.storefrontId + row.skuId}>
            <th scope="row" style={{ fontWeight: 600 }}>{names[row.skuId] ?? row.skuId}</th>
            <td className="k-col-num k-num">{row.previous?.kind === "SET" ? formatPrice(row.previous.basePriceMinor!) : <span className="k-muted">{t("prices.none")}</span>}</td>
            <td className="k-col-num k-num"><strong>{row.kind === "WITHDRAWN" ? "—" : formatPrice(row.basePriceMinor!)}</strong></td>
            <td className={"k-col-num k-num " + ((row.deltaMinor ?? 0) > 0 ? "k-up" : (row.deltaMinor ?? 0) < 0 ? "k-down" : "")}>
              {row.deltaMinor === null || row.differenceRatio === null ? "—" : `${row.deltaMinor > 0 ? "+" : ""}${formatPrice(row.deltaMinor)} (${formatPercent(row.differenceRatio)})`}</td>
            <td><div className="k-actions"><RowFlags row={row} /></div></td>
          </tr>)}</tbody>
        </table></div>
        <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: ".6rem" }}>
          <label className="k-field">{needsReason ? t("prices.reason") : t("prices.reason_optional")}
            <textarea className="k-input" rows={2} value={reason} maxLength={1000} required={needsReason} onChange={(event) => setReason(event.target.value)} />
          </label>
          {needsReason ? <p className="k-muted" style={{ margin: 0 }}>{t("prices.reason_required")}</p> : null}
          {large ? <label style={{ display: "flex", gap: ".5rem", alignItems: "center", fontWeight: 600 }}>
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />{t("prices.confirm_large")}
          </label> : null}
        </fieldset>
      </div>
      <footer>
        <button ref={closeRef} type="button" className="k-btn k-btn--secondary" disabled={busy} onClick={onCancel}>{t("prices.back")}</button>
        <button type="button" className="k-btn k-btn--primary" disabled={!canSave} onClick={() => onCommit(reason.trim() || undefined, confirmed)}>
          {busy ? t("pricing.loading") : `${t("prices.save")} (${changing})`}
        </button>
      </footer>
    </section>
  </div>;
}
