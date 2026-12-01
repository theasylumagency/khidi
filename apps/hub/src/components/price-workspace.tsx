"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { t } from "@khidi/i18n";
import { formatPrice, parsePriceInput, priceInputValue } from "@khidi/pricing/format";
import { createUuidV7 } from "@khidi/shared/uuid";
import { PricePreview, formatPercent, previewChanges, type PricePreviewRow } from "./price-preview.tsx";
import "./pricing.css";

export interface WorkspaceRow {
  skuId: string; code: string; name: string; typeName: string; amount: number | null; vatIncluded: boolean | null;
  expectedPriceId: string | null; setAt: string | null; author: string;
}
type Edit = { kind: "SET"; input: string } | { kind: "WITHDRAWN" };
interface PendingChange { row: WorkspaceRow; edit: Edit; amount: number | null; invalid: boolean }

export async function sendPriceRequest(payload: unknown, key?: string) {
  const response = await fetch("/api/prices", { method: "POST", headers: { "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) }, body: JSON.stringify(payload) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? t("prices.error"));
  return body;
}

function formatChanged(setAt: string | null, author: string) {
  if (!setAt) return "";
  const date = new Date(setAt).toLocaleDateString("en-GB", { timeZone: "Asia/Tbilisi", day: "2-digit", month: "2-digit", year: "numeric" }).replaceAll("/", ".");
  return t("prices.changed_by").replace("{date}", date).replace("{author}", author || "—");
}

/** Normalizes Georgian/Latin search text so "ბუფ" and "buf" both narrow the list quickly. */
function matches(row: WorkspaceRow, query: string) {
  if (!query) return true;
  const haystack = `${row.code} ${row.name} ${row.typeName}`.toLocaleLowerCase("ka-GE");
  return query.toLocaleLowerCase("ka-GE").split(/\s+/).filter(Boolean).every((part) => haystack.includes(part));
}

export function PriceWorkspace({ storefrontId, stores, rows, canEdit }: {
  storefrontId: string; stores: { id: string; label: string }[]; rows: WorkspaceRow[]; canEdit: boolean;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [preview, setPreview] = useState<PricePreviewRow[] | null>(null);
  const [source, setSource] = useState<"MANUAL" | "BULK">("MANUAL");
  const [requestKey, setRequestKey] = useState("");
  const [percent, setPercent] = useState("");
  const otherStores = stores.filter((row) => row.id !== storefrontId);
  const [copyFrom, setCopyFrom] = useState(otherStores[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const visible = useMemo(() => rows.filter((row) => matches(row, query)), [rows, query]);
  const byId = useMemo(() => new Map(rows.map((row) => [row.skuId, row])), [rows]);
  const names = useMemo(() => Object.fromEntries(rows.map((row) => [row.skuId, `${row.code} · ${row.name}`])), [rows]);

  // A row counts as changed only when its new value differs from the current one.
  const pending = useMemo(() => Object.entries(edits).flatMap(([skuId, edit]): PendingChange[] => {
    const row = byId.get(skuId);
    if (!row) return [];
    if (edit.kind === "WITHDRAWN") return row.amount === null ? [] : [{ row, edit, amount: null, invalid: false }];
    if (!edit.input.trim()) return [];
    const amount = parsePriceInput(edit.input);
    if (amount === null) return [{ row, edit, amount: null, invalid: true }];
    return amount === row.amount ? [] : [{ row, edit, amount, invalid: false }];
  }), [edits, byId]);
  const valid = pending.filter((item) => !item.invalid);
  const invalidCount = pending.length - valid.length;

  const setEdit = (skuId: string, edit: Edit | null) => setEdits((before) => {
    const next = { ...before };
    if (edit) next[skuId] = edit; else delete next[skuId];
    return next;
  });
  const toggle = (skuId: string, on: boolean) => setSelected((before) => {
    const next = new Set(before);
    if (on) next.add(skuId); else next.delete(skuId);
    return next;
  });
  const allVisibleSelected = visible.length > 0 && visible.every((row) => selected.has(row.skuId));

  function applyPercent() {
    const value = Number(percent.replace(",", ".").replace("−", "-"));
    if (!Number.isFinite(value) || value === 0 || value <= -100) { setNotice({ kind: "error", text: t("prices.adjust_help") }); return; }
    setEdits((before) => {
      const next = { ...before };
      for (const skuId of selected) {
        const row = byId.get(skuId);
        if (!row?.amount) continue;
        const amount = Math.round(row.amount * (1 + value / 100));
        if (amount > 0) next[skuId] = { kind: "SET", input: priceInputValue(amount) };
      }
      return next;
    });
    setNotice(null);
  }

  async function openPreview(copy: boolean) {
    setNotice(null);
    setBusy(true);
    try {
      if (copy) {
        const picked = [...selected];
        const body = await sendPriceRequest({ action: "copy-preview", sourceStorefrontId: copyFrom, targetStorefrontId: storefrontId, skuIds: picked,
          expectedPriceIds: Object.fromEntries(picked.map((skuId) => [skuId, byId.get(skuId)?.expectedPriceId ?? null])) });
        setSource("BULK"); setPreview(body.preview);
      } else {
        const changes = valid.map(({ row, edit, amount }) => ({ skuId: row.skuId, storefrontId, kind: edit.kind,
          ...(edit.kind === "SET" ? { basePriceMinor: amount! } : {}), expectedPriceId: row.expectedPriceId }));
        const nextSource = changes.length === 1 ? "MANUAL" : "BULK";
        const body = await sendPriceRequest({ action: "preview", batch: { changes, source: nextSource } });
        setSource(nextSource); setPreview(body.preview);
      }
      setRequestKey(createUuidV7());
    } catch (error) { setNotice({ kind: "error", text: error instanceof Error ? error.message : t("prices.error") }); }
    finally { setBusy(false); }
  }

  async function commit(reason: string | undefined, confirmLargeChanges: boolean) {
    if (!preview) return;
    setBusy(true);
    try {
      const result = await sendPriceRequest({ action: "commit", batch: { changes: previewChanges(preview), source, reason, confirmLargeChanges } }, requestKey);
      const saved = Array.isArray(result.rows) ? result.rows.length : preview.filter((row) => !row.unchanged).length;
      setPreview(null); setEdits({}); setSelected(new Set());
      setNotice({ kind: "ok", text: t("prices.saved").replace("{count}", String(saved)) });
      router.refresh();
    } catch (error) { setNotice({ kind: "error", text: error instanceof Error ? error.message : t("prices.error") }); }
    finally { setBusy(false); }
  }

  return <div className="price-desk">
    <div className="price-desk-toolbar">
      <label className="k-field price-desk-search">{t("prices.search")}
        <input className="k-input" type="search" value={query} placeholder={t("prices.search_placeholder")} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {canEdit && selected.size ? <div className="price-desk-bulk" role="group" aria-label={t("prices.selected").replace("{count}", String(selected.size))}>
        <strong>{t("prices.selected").replace("{count}", String(selected.size))}</strong>
        <label className="k-field">{t("prices.adjust_percent")}
          <span className="k-actions"><input className="k-input price-desk-percent" inputMode="decimal" value={percent} placeholder="10" title={t("prices.adjust_help")}
            onChange={(event) => setPercent(event.target.value)} />
          <button type="button" className="k-btn k-btn--secondary" disabled={!percent.trim()} onClick={applyPercent}>{t("prices.adjust_apply")}</button></span>
        </label>
        {otherStores.length ? <label className="k-field">{t("prices.copy_from")}
          <span className="k-actions"><select className="k-select" value={copyFrom} onChange={(event) => setCopyFrom(event.target.value)}>
            {otherStores.map((row) => <option key={row.id} value={row.id}>{row.label}</option>)}</select>
          <button type="button" className="k-btn k-btn--secondary" disabled={!copyFrom || busy} onClick={() => void openPreview(true)}>{t("prices.copy_apply")}</button></span>
        </label> : null}
        <button type="button" className="k-btn k-btn--ghost" onClick={() => setSelected(new Set())}>{t("prices.clear_selection")}</button>
      </div> : null}
    </div>

    {notice ? <p className={notice.kind === "ok" ? "k-toast" : "k-toast k-toast--error"} role={notice.kind === "ok" ? "status" : "alert"}>{notice.text}</p> : null}

    <div className="k-table-wrap" role="region" aria-label={t("prices.title")} tabIndex={0}>
      <table className="k-table price-desk-table">
        <thead><tr>
          {canEdit ? <th scope="col" className="k-col-check"><input type="checkbox" aria-label={t("prices.select_all")} checked={allVisibleSelected}
            onChange={(event) => setSelected((before) => { const next = new Set(before); for (const row of visible) { if (event.target.checked) next.add(row.skuId); else next.delete(row.skuId); } return next; })} /></th> : null}
          <th scope="col">{t("prices.col.product")}</th>
          <th scope="col" className="k-col-num">{t("prices.col.current")}</th>
          {canEdit ? <><th scope="col">{t("prices.col.new")}</th><th scope="col"><span className="hub-visually-hidden">{t("prices.col.actions")}</span></th></> : null}
        </tr></thead>
        <tbody>
          {visible.map((row) => {
            const edit = edits[row.skuId];
            const withdrawing = edit?.kind === "WITHDRAWN";
            const input = edit?.kind === "SET" ? edit.input : "";
            const amount = input.trim() ? parsePriceInput(input) : null;
            const invalid = input.trim().length > 0 && amount === null;
            const changed = withdrawing || (amount !== null && amount !== row.amount);
            const delta = amount !== null && row.amount ? amount - row.amount : null;
            return <tr key={row.skuId} className={changed ? "is-changed" : invalid ? "is-invalid" : undefined}>
              {canEdit ? <td className="k-col-check"><input type="checkbox" aria-label={`${t("pricing.select")} ${row.code}`} checked={selected.has(row.skuId)} onChange={(event) => toggle(row.skuId, event.target.checked)} /></td> : null}
              <td>
                <Link href={`/products/${row.skuId}`} className="price-desk-name">{row.name}</Link>
                <div className="k-muted"><span className="k-mono">{row.code}</span>{row.typeName ? ` · ${row.typeName}` : ""}</div>
              </td>
              <td className="k-col-num">
                {row.amount === null ? <span className="k-badge k-badge--warn">{t("prices.none")}</span>
                  : <span className={withdrawing ? "price-desk-current is-struck" : "price-desk-current"}>{formatPrice(row.amount)}</span>}
                {row.setAt ? <div className="k-muted">{formatChanged(row.setAt, row.author)}</div> : null}
              </td>
              {canEdit ? <>
                <td>
                  {withdrawing ? <span className="k-badge k-badge--danger">{t("prices.will_withdraw")}</span> : <div className="price-desk-input">
                    <input className="k-input" inputMode="decimal" aria-label={`${t("prices.col.new")} ${row.code}`} aria-invalid={invalid || undefined}
                      placeholder={row.amount === null ? "0.00" : priceInputValue(row.amount)} value={input} disabled={busy}
                      onChange={(event) => setEdit(row.skuId, event.target.value ? { kind: "SET", input: event.target.value } : null)} />
                    <span aria-hidden="true">₾</span>
                    {delta !== null && delta !== 0 && row.amount ? <span className={"k-num " + (delta > 0 ? "k-up" : "k-down")}>{formatPercent(delta / row.amount)}</span> : null}
                    {amount !== null && row.amount === null ? <span className="k-badge k-badge--info">{t("prices.flag_first")}</span> : null}
                  </div>}
                  {invalid ? <div className="k-error">{t("prices.invalid_amount")}</div> : null}
                </td>
                <td className="price-desk-row-actions">
                  {edit ? <button type="button" className="k-btn k-btn--ghost k-btn--sm" onClick={() => setEdit(row.skuId, null)}>{t("prices.undo")}</button>
                    : row.amount !== null ? <button type="button" className="k-btn k-btn--ghost k-btn--sm price-desk-withdraw" onClick={() => setEdit(row.skuId, { kind: "WITHDRAWN" })}>{t("prices.withdraw")}</button> : null}
                </td>
              </> : null}
            </tr>;
          })}
          {!visible.length ? <tr><td colSpan={canEdit ? 5 : 2} className="k-muted" style={{ padding: "1.5rem", textAlign: "center" }}>{t("prices.no_rows")}</td></tr> : null}
        </tbody>
      </table>
    </div>

    {canEdit && pending.length ? <div className="k-sticky-bar" role="region" aria-label={t("prices.pending_count").replace("{count}", String(valid.length))}>
      <div>
        <strong>{t("prices.pending_count").replace("{count}", String(valid.length))}</strong>
        {invalidCount ? <div className="k-error">{t("prices.invalid_amount")}</div> : null}
      </div>
      <div className="k-actions">
        <button type="button" className="k-btn k-btn--secondary" disabled={busy} onClick={() => setEdits({})}>{t("prices.discard_all")}</button>
        <button type="button" className="k-btn k-btn--primary" disabled={busy || !valid.length || invalidCount > 0} onClick={() => void openPreview(false)}>
          {busy ? t("pricing.loading") : t("prices.review")}
        </button>
      </div>
    </div> : null}

    {preview ? <PricePreview key={requestKey} rows={preview} names={names} busy={busy} onCommit={(reason, confirmed) => void commit(reason, confirmed)} onCancel={() => setPreview(null)} /> : null}
  </div>;
}
