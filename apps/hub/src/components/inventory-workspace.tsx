"use client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { t } from "@khidi/i18n";
import { createUuidV7 } from "@khidi/shared/uuid";
import { inventoryPost } from "./inventory-client.ts";
import { Button, DataTable, EmptyRow, Field, NumberInput, Select, StatusBadge, StickySaveBar, TextInput } from "./ui/index.ts";
import "./inventory.css";
import "./pricing.css";

export interface InventoryRow {skuId:string;code:string;name:string;allocationId:string|null;availableToSell:number;reserved:number;committed:number;minimumStock:number;status:string}
interface RequestChoice {id:string;allocationId:string;status:string}
interface Preview {skuId:string;target:number;previousAvailable:number;delta:number;reserved:number;committed:number;replenishmentRequestId?:string}

/** Single-row confirmation, kept for reuse and tests: what changes, and what stays protected. */
export function AvailabilityConfirmation({preview,busy,onConfirm,onCancel}:{preview:Preview;busy:boolean;onConfirm:()=>void;onCancel:()=>void}) {
  return <section className="inventory-confirm" aria-label={t("inventory.preview")}>
    <h2>{t("inventory.free")}: {preview.previousAvailable} → {preview.target} ({preview.delta>=0?"+":""}{preview.delta})</h2>
    <p>{t("inventory.reserved")}: {preview.reserved} · {t("inventory.committed")}: {preview.committed}</p>
    <p>{t("inventory.protected")}</p>
    <Button variant="primary" disabled={busy} onClick={onConfirm}>{t("inventory.confirm")}</Button> <Button disabled={busy} onClick={onCancel}>{t("inventory.cancel")}</Button>
  </section>;
}

type Filter = "all" | "undeclared" | "in_stock" | "low";
interface Edit { target?: string; minimum?: string }
interface Planned { row: InventoryRow; target: number | null; minimum: number | null; preview: Preview | null; key: string; requestId: string; error?: string }

const parseCount = (value: string | undefined) => {
  if (value === undefined || value.trim() === "") return undefined;
  return /^\d+$/.test(value.trim()) && Number(value) <= 2_147_483_647 ? Number(value) : null;
};

function StockPreview({ plan, busy, names, requests, onRequest, onSave, onCancel }: {
  plan: Planned[]; busy: boolean; names: Record<string, string>; requests: RequestChoice[];
  onRequest: (skuId: string, requestId: string) => void; onSave: () => void; onCancel: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const latest = useRef({ busy, onCancel });
  latest.current = { busy, onCancel };
  useEffect(() => {
    close.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !latest.current.busy) latest.current.onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return <div className="k-modal-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
    <section className="k-modal" role="dialog" aria-modal="true" aria-labelledby="stock-preview-title">
      <header><h2 id="stock-preview-title">{t("stock.preview_title")}</h2><p>{t("stock.preview_lead")}</p></header>
      <div className="k-modal-body">
        <DataTable label={t("stock.preview_title")}>
          <thead><tr><th scope="col">{t("stock.col.product")}</th><th scope="col" className="k-col-num">{t("stock.preview_before")}</th>
            <th scope="col" className="k-col-num">{t("stock.preview_after")}</th><th scope="col" className="k-col-num">{t("stock.preview_diff")}</th>
            <th scope="col" className="k-col-num">{t("stock.preview_held")}</th><th scope="col">{t("stock.preview_minimum")}</th><th scope="col">{t("stock.preview_request")}</th></tr></thead>
          <tbody>{plan.map((item) => {
            const open = requests.filter((r) => r.allocationId === item.row.allocationId && ["OPEN", "ACKNOWLEDGED"].includes(r.status));
            return <tr key={item.row.skuId}>
              <th scope="row" style={{ fontWeight: 600 }}>{names[item.row.skuId]}{item.error ? <div className="k-error">{t("stock.row_error").replace("{error}", item.error)}</div> : null}</th>
              <td className="k-col-num k-num">{item.preview ? item.preview.previousAvailable : "—"}</td>
              <td className="k-col-num k-num"><strong>{item.preview ? item.preview.target : "—"}</strong></td>
              <td className={"k-col-num k-num " + ((item.preview?.delta ?? 0) > 0 ? "k-up" : (item.preview?.delta ?? 0) < 0 ? "k-down" : "")}>{item.preview ? `${item.preview.delta > 0 ? "+" : ""}${item.preview.delta}` : "—"}</td>
              <td className="k-col-num k-num">{item.preview ? item.preview.reserved + item.preview.committed : item.row.reserved + item.row.committed}</td>
              <td className="k-num">{item.minimum !== null ? `${item.row.minimumStock} → ${item.minimum}` : "—"}</td>
              <td>{item.preview && open.length ? <Select aria-label={t("inventory.request_link")} value={item.requestId} disabled={busy} onChange={(event) => onRequest(item.row.skuId, event.target.value)}>
                <option value="">{t("inventory.none")}</option>{open.map((r) => <option key={r.id} value={r.id}>{t(r.status === "OPEN" ? "inventory.status.OPEN" : "inventory.status.ACKNOWLEDGED")}</option>)}
              </Select> : <span className="k-muted">—</span>}</td>
            </tr>;
          })}</tbody>
        </DataTable>
      </div>
      <footer>
        <Button ref={close} disabled={busy} onClick={onCancel}>{t("stock.back")}</Button>
        <Button variant="primary" disabled={busy} onClick={onSave}>{busy ? t("inventory.loading") : t("stock.save").replace("{count}", String(plan.length))}</Button>
      </footer>
    </section>
  </div>;
}

export function InventoryWorkspace({storefrontId,rows,requests,initialSearch=""}:{storefrontId:string;rows:InventoryRow[];requests:RequestChoice[];initialSearch?:string}) {
  const router = useRouter();
  const [search, setSearch] = useState(initialSearch);
  const [filter, setFilter] = useState<Filter>("all");
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [plan, setPlan] = useState<Planned[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [requestFor, setRequestFor] = useState<string | null>(null);
  const [requestQty, setRequestQty] = useState("1");
  const names = useMemo(() => Object.fromEntries(rows.map((row) => [row.skuId, `${row.code} · ${row.name}`])), [rows]);
  const visible = rows.filter((row) => {
    const text = `${row.code} ${row.name}`.toLocaleLowerCase("ka-GE");
    if (search && !search.toLocaleLowerCase("ka-GE").split(/\s+/).filter(Boolean).every((part) => text.includes(part))) return false;
    if (filter === "undeclared") return !row.allocationId;
    if (filter === "in_stock") return !!row.allocationId && row.availableToSell > 0;
    if (filter === "low") return !!row.allocationId && ["LOW_STOCK", "OUT_OF_STOCK"].includes(row.status);
    return true;
  });
  const declared = rows.filter((row) => row.allocationId).length;

  // A row is pending when its typed target or minimum differs from the stored value.
  const pending = rows.flatMap((row) => {
    const edit = edits[row.skuId];
    if (!edit) return [];
    const target = parseCount(edit.target), minimum = parseCount(edit.minimum);
    const invalid = target === null || minimum === null;
    const targetChange = typeof target === "number" && (target !== row.availableToSell || !row.allocationId);
    const minimumChange = typeof minimum === "number" && !!row.allocationId && minimum !== row.minimumStock;
    return invalid || targetChange || minimumChange ? [{ row, target: targetChange ? target as number : null, minimum: minimumChange ? minimum as number : null, invalid }] : [];
  });
  const invalidCount = pending.filter((item) => item.invalid).length;
  const setEdit = (skuId: string, patch: Edit) => setEdits((before) => {
    const next = { ...before, [skuId]: { ...before[skuId], ...patch } };
    if (!next[skuId]!.target && !next[skuId]!.minimum) delete next[skuId];
    return next;
  });

  async function review() {
    setBusy(true); setNotice(null);
    try {
      const items = pending.filter((item) => !item.invalid);
      const previews = await Promise.all(items.map(async (item): Promise<Planned> => {
        if (item.target === null) return { row: item.row, target: null, minimum: item.minimum, preview: null, key: "", requestId: "" };
        try {
          const body = await inventoryPost("preview", { skuId: item.row.skuId, storefrontId, target: item.target });
          return { row: item.row, target: item.target, minimum: item.minimum, preview: body.preview, key: createUuidV7(), requestId: "" };
        } catch (error) {
          return { row: item.row, target: item.target, minimum: item.minimum, preview: null, key: "", requestId: "", error: error instanceof Error ? error.message : t("scanning.error") };
        }
      }));
      setPlan(previews);
    } finally { setBusy(false); }
  }

  /** Each product is its own atomic declaration (ADR-013); the batch is a sequence, never one cross-product transaction. */
  async function save() {
    if (!plan) return;
    setBusy(true); setNotice(null);
    const failed: Planned[] = [];
    let ok = 0;
    for (const item of plan) {
      try {
        if (item.error && !item.preview && item.target !== null) throw new Error(item.error);
        if (item.preview) await inventoryPost("set", { skuId: item.row.skuId, storefrontId, target: item.preview.target, ...(item.requestId ? { replenishmentRequestId: item.requestId } : {}) }, item.key);
        if (item.minimum !== null && item.row.allocationId) await inventoryPost("minimum", { allocationId: item.row.allocationId, minimum: item.minimum }, createUuidV7());
        ok++;
      } catch (error) { failed.push({ ...item, error: error instanceof Error ? error.message : t("scanning.error") }); }
    }
    setEdits((before) => Object.fromEntries(Object.entries(before).filter(([skuId]) => failed.some((item) => item.row.skuId === skuId))));
    if (failed.length) { setPlan(failed); setNotice({ kind: "error", text: t("stock.partial").replace("{ok}", String(ok)).replace("{failed}", String(failed.length)) }); }
    else { setPlan(null); setNotice({ kind: "ok", text: t("stock.saved").replace("{count}", String(ok)) }); }
    setBusy(false);
    router.refresh();
  }

  async function sendRequest(row: InventoryRow) {
    const quantity = parseCount(requestQty);
    if (!row.allocationId || !quantity) { setNotice({ kind: "error", text: t("stock.invalid") }); return; }
    setBusy(true); setNotice(null);
    try { await inventoryPost("request", { allocationId: row.allocationId, quantity }, createUuidV7()); setRequestFor(null); setNotice({ kind: "ok", text: t("stock.request_sent") }); router.refresh(); }
    catch (error) { setNotice({ kind: "error", text: error instanceof Error ? error.message : t("scanning.error") }); }
    finally { setBusy(false); }
  }

  return <section className="stock-desk">
    <p className="inventory-risk">{t("inventory.risk")}</p>
    <div className="stock-desk-toolbar">
      <Field label={t("inventory.search")} grow><TextInput type="search" value={search} placeholder={t("prices.search_placeholder")} onChange={(event) => setSearch(event.target.value)} /></Field>
      <Field label={t("stock.filter")}><Select value={filter} onChange={(event) => setFilter(event.target.value as Filter)}>
        {(["all", "undeclared", "in_stock", "low"] as const).map((key) => <option key={key} value={key}>{t(`stock.filter.${key}`)}</option>)}
      </Select></Field>
      <span className="k-muted stock-desk-summary">{t("stock.summary").replace("{total}", String(rows.length)).replace("{declared}", String(declared)).replace("{undeclared}", String(rows.length - declared))}</span>
    </div>
    {notice ? <p className={notice.kind === "ok" ? "k-toast" : "k-toast k-toast--error"} role={notice.kind === "ok" ? "status" : "alert"}>{notice.text}</p> : null}
    <DataTable label={t("stock.title")} className="stock-desk-table">
      <thead><tr>
        <th scope="col">{t("stock.col.product")}</th><th scope="col" className="k-col-num">{t("stock.col.free")}</th><th scope="col" className="k-col-num">{t("stock.col.held")}</th>
        <th scope="col">{t("stock.col.new")}</th><th scope="col">{t("stock.col.minimum")}</th><th scope="col"><span className="hub-visually-hidden">{t("inventory.preview")}</span></th>
      </tr></thead>
      <tbody>
        {visible.map((row) => {
          const edit = edits[row.skuId] ?? {};
          const target = parseCount(edit.target), minimum = parseCount(edit.minimum);
          const changed = pending.some((item) => item.row.skuId === row.skuId && !item.invalid);
          const invalid = target === null || minimum === null;
          const delta = typeof target === "number" ? target - row.availableToSell : null;
          const open = requests.filter((r) => r.allocationId === row.allocationId && ["OPEN", "ACKNOWLEDGED"].includes(r.status)).length;
          return <tr key={row.skuId} className={changed ? "is-changed" : invalid ? "is-invalid" : undefined}>
            <td><Link href={`/products/${row.skuId}`} className="price-desk-name">{row.name}</Link>
              <div className="k-muted"><span className="k-mono">{row.code}</span>
                {row.allocationId && row.status !== "NORMAL" ? <> · <StatusBadge tone={row.status === "OUT_OF_STOCK" ? "danger" : "warn"}>{t(row.status === "OUT_OF_STOCK" ? "inventory.status.OUT_OF_STOCK" : "inventory.status.LOW_STOCK")}</StatusBadge></> : null}
                {open ? <> · <StatusBadge tone="info">{t("stock.open_request").replace("{count}", String(open))}</StatusBadge></> : null}</div></td>
            <td className="k-col-num">{row.allocationId ? <strong className="price-desk-current">{row.availableToSell}</strong> : <StatusBadge tone="warn">{t("inventory.undeclared")}</StatusBadge>}</td>
            <td className="k-col-num k-num">{row.reserved} / {row.committed}</td>
            <td><div className="price-desk-input">
              <NumberInput aria-label={`${t("stock.col.new")} ${row.code}`} placeholder={String(row.availableToSell)} value={edit.target ?? ""} disabled={busy}
                aria-invalid={target === null || undefined} onChange={(event) => setEdit(row.skuId, { target: event.target.value })} />
              {delta ? <span className={"k-num " + (delta > 0 ? "k-up" : "k-down")}>{delta > 0 ? "+" : ""}{delta}</span> : null}
            </div>{target === null ? <div className="k-error">{t("stock.invalid")}</div> : null}</td>
            <td>{row.allocationId ? <NumberInput aria-label={`${t("stock.col.minimum")} ${row.code}`} placeholder={String(row.minimumStock)} value={edit.minimum ?? ""} disabled={busy}
              aria-invalid={minimum === null || undefined} style={{ width: "5.5rem" }} onChange={(event) => setEdit(row.skuId, { minimum: event.target.value })} /> : <span className="k-muted">—</span>}</td>
            <td className="price-desk-row-actions">
              {edits[row.skuId] ? <Button variant="ghost" size="sm" onClick={() => setEdits((before) => { const next = { ...before }; delete next[row.skuId]; return next; })}>{t("stock.undo")}</Button>
                : row.allocationId ? requestFor === row.skuId ? <span className="k-actions">
                  <NumberInput aria-label={t("inventory.quantity")} value={requestQty} style={{ width: "4.5rem" }} onChange={(event) => setRequestQty(event.target.value)} />
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => void sendRequest(row)}>{t("stock.request_send")}</Button>
                  <Button size="sm" variant="ghost" onClick={() => setRequestFor(null)}>✕</Button>
                </span> : <Button variant="ghost" size="sm" onClick={() => { setRequestFor(row.skuId); setRequestQty("1"); }}>{t("stock.request")}</Button> : null}
            </td>
          </tr>;
        })}
        {!visible.length ? <EmptyRow colSpan={6}>{t("stock.no_rows")}</EmptyRow> : null}
      </tbody>
    </DataTable>
    {pending.length ? <StickySaveBar label={t("stock.pending").replace("{count}", String(pending.length - invalidCount))}
      summary={<><strong>{t("stock.pending").replace("{count}", String(pending.length - invalidCount))}</strong>{invalidCount ? <div className="k-error">{t("stock.invalid")}</div> : null}</>}>
      <Button disabled={busy} onClick={() => setEdits({})}>{t("stock.discard")}</Button>
      <Button variant="primary" disabled={busy || invalidCount > 0 || pending.length === invalidCount} onClick={() => void review()}>{busy ? t("inventory.loading") : t("stock.review")}</Button>
    </StickySaveBar> : null}
    {plan ? <StockPreview plan={plan} busy={busy} names={names} requests={requests}
      onRequest={(skuId, requestId) => setPlan((before) => before?.map((item) => item.row.skuId === skuId ? { ...item, requestId } : item) ?? null)}
      onSave={() => void save()} onCancel={() => setPlan(null)} /> : null}
  </section>;
}
