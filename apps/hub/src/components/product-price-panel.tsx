"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { t } from "@khidi/i18n";
import { formatPrice, parsePriceInput, priceInputValue } from "@khidi/pricing/format";
import { createUuidV7 } from "@khidi/shared/uuid";
import { PricePreview, previewChanges, type PricePreviewRow } from "./price-preview.tsx";
import { sendPriceRequest } from "./price-workspace.tsx";
import "./pricing.css";

export interface ProductPriceStore {
  storefrontId: string; name: string; defaultVat: boolean;
  current: { amount: number; vatIncluded: boolean; setAt: string; author: string } | null;
  expectedPriceId: string | null;
}

/** Every storefront's current price for one product, with an in-place edit that goes through the same preview as the price desk. */
export function ProductPricePanel({ skuId, productName, stores, canEdit, admin, archived, history }: {
  skuId: string; productName: string; stores: ProductPriceStore[]; canEdit: boolean; admin: boolean; archived: boolean; history?: ReactNode;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [vat, setVat] = useState("");
  const [preview, setPreview] = useState<PricePreviewRow[] | null>(null);
  const [requestKey, setRequestKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const amount = parsePriceInput(input);
  const invalid = input.trim().length > 0 && amount === null;

  function startEdit(store: ProductPriceStore) {
    setEditing(store.storefrontId); setInput(store.current ? priceInputValue(store.current.amount) : ""); setVat(""); setNotice(null);
  }
  async function review(store: ProductPriceStore, kind: "SET" | "WITHDRAWN") {
    setBusy(true); setNotice(null);
    try {
      const change = { skuId, storefrontId: store.storefrontId, kind, expectedPriceId: store.expectedPriceId,
        ...(kind === "SET" ? { basePriceMinor: amount! } : {}), ...(kind === "SET" && vat ? { vatIncluded: vat === "true" } : {}) };
      const body = await sendPriceRequest({ action: "preview", batch: { changes: [change], source: "MANUAL" } });
      setPreview(body.preview); setRequestKey(createUuidV7());
    } catch (error) { setNotice({ kind: "error", text: error instanceof Error ? error.message : t("prices.error") }); }
    finally { setBusy(false); }
  }
  async function commit(reason: string | undefined, confirmLargeChanges: boolean) {
    if (!preview) return;
    setBusy(true);
    try {
      await sendPriceRequest({ action: "commit", batch: { changes: previewChanges(preview), source: "MANUAL", reason, confirmLargeChanges } }, requestKey);
      setPreview(null); setEditing(null); setInput("");
      setNotice({ kind: "ok", text: t("prices.saved").replace("{count}", "1") });
      router.refresh();
    } catch (error) { setNotice({ kind: "error", text: error instanceof Error ? error.message : t("prices.error") }); }
    finally { setBusy(false); }
  }

  return <section className="k-card" id="prices" aria-labelledby="product-prices-title">
    <div className="k-card-head">
      <h2 id="product-prices-title">{t("prices.panel_title")}</h2>
      <Link href="/prices" className="k-btn k-btn--ghost k-btn--sm">{t("prices.panel_all")} →</Link>
    </div>
    {notice ? <p className={notice.kind === "ok" ? "k-toast" : "k-toast k-toast--error"} role={notice.kind === "ok" ? "status" : "alert"}>{notice.text}</p> : null}
    {stores.length ? <ul className="price-panel-list">
      {stores.map((store) => {
        const isEditing = editing === store.storefrontId;
        const vatShown = store.current?.vatIncluded ?? store.defaultVat;
        return <li key={store.storefrontId} className="price-panel-row">
          <div>
            <div className="price-panel-store">{store.name}</div>
            {store.current ? <>
              <div className="price-panel-amount">{formatPrice(store.current.amount)}</div>
              <div className="k-muted">{t(vatShown ? "prices.vat_included_short" : "prices.vat_excluded_short")} · {t("prices.changed_by")
                .replace("{date}", new Date(store.current.setAt).toLocaleDateString("en-GB", { timeZone: "Asia/Tbilisi", day: "2-digit", month: "2-digit", year: "numeric" }).replaceAll("/", "."))
                .replace("{author}", store.current.author || "—")}</div>
            </> : <span className="k-badge k-badge--warn">{t("prices.none")}</span>}
          </div>
          {canEdit && !archived && !isEditing ? <div className="k-actions">
            <button type="button" className="k-btn k-btn--secondary k-btn--sm" disabled={busy} onClick={() => startEdit(store)}>{store.current ? t("prices.edit") : t("prices.set_first")}</button>
            {store.current ? <button type="button" className="k-btn k-btn--danger k-btn--sm" disabled={busy} onClick={() => void review(store, "WITHDRAWN")}>{t("prices.withdraw")}</button> : null}
          </div> : null}
          {isEditing ? <form className="price-panel-edit" onSubmit={(event) => { event.preventDefault(); if (amount !== null) void review(store, "SET"); }}>
            <label className="k-field">{t("prices.col.new")} (₾)
              <input className="k-input" inputMode="decimal" autoFocus value={input} aria-invalid={invalid || undefined} onChange={(event) => setInput(event.target.value)} />
            </label>
            {admin ? <label className="k-field">{t("prices.vat")}
              <select className="k-select" value={vat} onChange={(event) => setVat(event.target.value)}>
                <option value="">{t("prices.vat_keep")} ({t(vatShown ? "prices.vat_included_short" : "prices.vat_excluded_short")})</option>
                <option value="true">{t("prices.vat_included_short")}</option>
                <option value="false">{t("prices.vat_excluded_short")}</option>
              </select>
            </label> : null}
            <div className="k-actions">
              <button type="submit" className="k-btn k-btn--primary" disabled={busy || amount === null}>{t("prices.review")}</button>
              <button type="button" className="k-btn k-btn--secondary" disabled={busy} onClick={() => setEditing(null)}>{t("prices.cancel")}</button>
            </div>
            {invalid ? <div className="k-error" style={{ flexBasis: "100%" }}>{t("prices.invalid_amount")}</div> : null}
          </form> : null}
        </li>;
      })}
    </ul> : <p className="k-muted">{t("prices.panel_no_stores")}</p>}
    {history ? <details className="price-panel-history"><summary>{t("prices.history_toggle")}</summary>{history}</details> : null}
    {preview ? <PricePreview key={requestKey} rows={preview} names={{ [skuId]: productName }} busy={busy}
      onCommit={(reason, confirmed) => void commit(reason, confirmed)} onCancel={() => setPreview(null)} /> : null}
  </section>;
}
