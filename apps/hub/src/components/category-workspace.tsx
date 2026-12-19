"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition, type FormEvent } from "react";
import { t } from "@khidi/i18n";
import type { CategoryChange } from "@khidi/products";
import { adminSetupSender } from "../lib/admin-setup-client.ts";
import { AuthDialog } from "./auth-dialog.tsx";
import { categoryTree, parentOptions, type CategoryRow, type Workspace } from "./category-tree.ts";
import { StrongReauthentication } from "./strong-reauthentication.tsx";
import { HubIcon } from "./hub-icon.tsx";

const primary = "k-btn k-btn--primary";
const secondary = "k-btn k-btn--secondary";
const ghost = "k-btn k-btn--ghost";
const danger = "k-btn k-btn--danger";
const unassigned = "unassigned";
type Decision = { change: CategoryChange; title: string; description: string };
type Notice = { text: string; error?: boolean; stale?: boolean };
type Editor = { current?: CategoryRow; parent: string | null };

function CategoryEditor({ editor, rows, revision, cancel, commit }: {
  editor: Editor; rows: CategoryRow[]; revision: string; cancel(): void; commit(change: CategoryChange): void;
}) {
  const { current, parent } = editor;
  const [parentId, setParentId] = useState(parent);
  const [name, setName] = useState(current?.nameKa ?? "");
  const siblings = rows.filter(c => c.parentId === parentId && c.id !== current?.id);
  const duplicate = siblings.some(c => c.nameKa.toLowerCase() === name.trim().toLowerCase());
  const order = current && current.parentId === parentId
    ? current.sortOrder : Math.min(999999, (siblings.at(-1)?.sortOrder ?? 0) + 10);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || duplicate) return;
    const fields = new FormData(event.currentTarget);
    const values = {
      revision, nameKa: name.trim(), nameEn: String(fields.get("nameEn")).trim() || undefined,
      parentId, sortOrder: Number(fields.get("sortOrder"))
    };
    commit(current ? { ...values, action: "edit", id: current.id } : { ...values, action: "create" });
  }

  return <form className="cat-editor" onSubmit={submit}>
    <h2>{current ? current.nameKa : t("categories.add")}</h2>
    <label className="k-field">{t("setup.label_ka")}
      <input autoFocus required maxLength={120} className="k-input" value={name}
        aria-invalid={duplicate} onChange={e => setName(e.target.value)} />
      {duplicate && <span className="k-error" role="alert">{t("categories.duplicate")}</span>}
    </label>
    <label className="k-field">{t("categories.english")}
      <input name="nameEn" maxLength={120} className="k-input" defaultValue={current?.nameEn ?? ""} />
    </label>
    <div className="cat-placement">
      <label className="k-field">{t("categories.parent")}
        <select className="k-select" value={parentId ?? ""} onChange={e => setParentId(e.target.value || null)}>
          <option value="">{t("categories.root")}</option>
          {parentOptions(rows, current).map(row => <option key={row.id} value={row.id}>{row.path}</option>)}
        </select>
      </label>
      <label className="k-field">{t("categories.order")}
        <input key={parentId ?? ""} name="sortOrder" type="number" inputMode="numeric" required
          min={0} max={999999} step={1} defaultValue={order} className="k-input" />
      </label>
    </div>
    <span className="k-muted">{t("categories.orderHelp")}</span>
    <div className="k-actions">
      <button className={primary} type="submit" disabled={duplicate || !name.trim()}>{t(current ? "categories.save" : "setup.create")}</button>
      <button type="button" className={secondary} onClick={cancel}>{t("auth.cancel")}</button>
    </div>
  </form>;
}

function AssignProducts({ scope, current, all, rows, revision, confirm }: {
  scope: Workspace["products"]; current?: CategoryRow; all: Workspace["products"];
  rows: CategoryRow[]; revision: string; confirm(value: Decision): void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(new Set<string>());
  const [destination, setDestination] = useState("");
  const [incoming, setIncoming] = useState(false);
  const [onlySelected, setOnlySelected] = useState(false);
  const products = incoming && current ? all.filter(p => p.categoryId !== current.id) : scope;
  const labels = new Map(rows.map(row => [row.id, row.path]));
  const search = query.trim().toLowerCase();
  const visible = products.filter(product => onlySelected ? selected.has(product.id)
    : !search || [product.internalSku, product.displayNameKa, product.modelCode].some(value => value?.toLowerCase().includes(search)));
  const allChecked = visible.length > 0 && visible.every(p => selected.has(p.id));
  const move = products.filter(p => selected.has(p.id) && p.categoryId !== destination).map(p => p.id);
  const target = labels.get(destination);
  function toggle(ids: string[], checked: boolean) {
    const next = new Set(selected);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    if (!next.size) setOnlySelected(false);
    setSelected(next);
  }

  return <div className="cat-products">
    {current && (!selected.size || incoming) && <div className="k-actions">
      <button type="button" className={incoming ? secondary : primary} onClick={() => {
        setIncoming(!incoming);
        setDestination(incoming ? "" : current.id);
        setSelected(new Set());
        setQuery("");
        setOnlySelected(false);
      }}>{t(incoming ? "auth.cancel" : "categories.fromOther")}</button>
      {incoming && <span className="k-muted">{t("categories.incoming")}</span>}
    </div>}
    {products.length === 0 ? <p className="hub-empty">{t(incoming ? "categories.allHere" : "categories.empty")}</p> : <>
    <div className="cat-search">
      <label className="k-field"><span className="hub-visually-hidden">{t("content.search")}</span>
        <input className="k-input" type="search" disabled={onlySelected} placeholder={t("ui.search_placeholder")} value={query} onChange={e => setQuery(e.target.value)} />
      </label>
      <span className="k-muted" role="status">{t("categories.count").replace("{n}", String(visible.length))}</span>
    </div>
    {selected.size > 0 && <div className="cat-selection">
      <div className="k-actions">
        <strong>{t("categories.selected").replace("{n}", String(selected.size))}</strong>
        <label><input type="checkbox" checked={onlySelected} onChange={e => setOnlySelected(e.target.checked)} /> {t("categories.onlySelected")}</label>
        <button className={ghost} type="button" onClick={() => { setSelected(new Set()); setOnlySelected(false); }}>{t("categories.clear")}</button>
      </div>
      <div className="cat-destination">
        <select className="k-select" disabled={incoming} aria-label={t("categories.target")} value={destination} onChange={e => setDestination(e.target.value)}>
          <option value="">{t("categories.target")}</option>
          {rows.map(row => <option key={row.id} value={row.id}>{row.path}</option>)}
        </select>
        <button type="button" className={primary} disabled={!target || !move.length || selected.size > 500}
          onClick={() => target && confirm({
            title: t("categories.moveTitle"),
            description: t("categories.moveConfirm").replace("{n}", String(move.length)).replace("{name}", () => target),
            change: { action: "assign", id: destination, skuIds: move, revision }
          })}>{t("categories.move")} ({move.length})</button>
      </div>
      {target && !move.length && <span className="k-muted">{t("categories.unchanged")}</span>}
      {selected.size > 500 && <span className="k-error">{t("categories.limit")}</span>}
    </div>}
    {visible.length === 0 ? <p className="hub-empty">{t("content.no_matches")}</p> :
      <div className="k-table-wrap cat-list" role="region" aria-label={t("content.catalog_table")} tabIndex={0}>
        <table className="k-table">
          <thead><tr>
            <th scope="col" className="k-col-check"><input type="checkbox" aria-label={t("categories.select")} checked={allChecked}
              onChange={e => toggle(visible.map(p => p.id), e.target.checked)} /></th>
            <th scope="col">{t("ui.catalog.product")}</th><th scope="col">{t("product.category")}</th>
          </tr></thead>
          <tbody>{visible.map(p => {
            const name = p.displayNameKa || p.modelCode || t("ui.unnamed_product");
            return <tr key={p.id} data-selected={selected.has(p.id)}>
              <td><input id={"cat-item-" + p.id} type="checkbox" checked={selected.has(p.id)} onChange={e => toggle([p.id], e.target.checked)} /></td>
              <td><label htmlFor={"cat-item-" + p.id}>{name}<small className="k-mono">{p.internalSku}</small></label></td>
              <td>{labels.get(p.categoryId) ?? t("categories.unassigned")}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
    </>}
  </div>;
}

function archiveBlock(row: CategoryRow, rows: CategoryRow[]) {
  if (row.defaultTypeCount) return t("categories.hasDefaults");
  if (rows.some(c => c.parentId === row.id)) return t("categories.hasChildren");
  if (row.skuCount) return t("categories.hasProducts");
  if (row.otherReferences) return t("categories.referenced");
  return "";
}

export function CategoryWorkspace({ workspace, sharedDevice }: { workspace: Workspace; sharedDevice: boolean }) {
  const { revision, categories, products } = workspace;
  const rows = useMemo(() => categoryTree(categories), [categories]);
  const byId = new Map(rows.map(row => [row.id, row]));
  const archived = categories.filter(c => c.archived);
  const withoutCategory = products.filter(p => !byId.has(p.categoryId));
  const router = useRouter();
  const [refreshing, refresh] = useTransition();
  const [busy, setBusy] = useState(false);
  const [activeId, setActiveId] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [reauth, setReauth] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const sender = useRef<ReturnType<typeof adminSetupSender> | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const current = byId.get(activeId);
  const unclassified = activeId === unassigned && withoutCategory.length > 0;
  const scope = current ? products.filter(p => p.categoryId === current.id) : unclassified ? withoutCategory : products;
  const blocked = current ? archiveBlock(current, rows) : "";

  function reload() {
    refresh(() => router.refresh());
  }
  function select(id: string) {
    setActiveId(id);
    setNotice(null);
  }
  function confirm(value: Decision) {
    trigger.current = document.activeElement as HTMLElement;
    setDecision(value);
  }
  async function commit(change: CategoryChange) {
    if (busy || refreshing) return;
    if (!decision) trigger.current = document.activeElement as HTMLElement;
    setDecision(null);
    setNotice(null);
    setBusy(true);
    try {
      sender.current ??= adminSetupSender("/api/products/categories");
      const { response, body } = await sender.current(change);
      if (response.status === 428 && body.code === "RECENT_AUTH_REQUIRED") {
        setReauth(true);
        return;
      }
      if (!response.ok) {
        const reason = "blockedReason" in body ? body.blockedReason : null;
        const text = reason === "duplicate" ? t("categories.duplicate")
          : body.code === "VALIDATION_ERROR" ? t("categories.invalid")
          : body.error ?? t("users.failed");
        setNotice({ text, error: true, stale: reason !== "duplicate" && [404, 409, 412].includes(response.status) });
        return;
      }
      setEditor(null);
      if (change.action === "archive") setActiveId("");
      else if ("categoryId" in body && typeof body.categoryId === "string") setActiveId(body.categoryId);
      setNotice({ text: change.action === "assign"
        ? t("categories.moved").replace("{n}", String(change.skuIds.length)) : t("users.saved") });
      reload();
    } catch {
      setNotice({ text: t("auth.network_error"), error: true });
    } finally {
      setBusy(false);
    }
  }
  return <div className="hub-stack cat-work">
    <header className="hub-page-toolbar">
      <div>
        <Link href="/products" className="cat-back">← {t("content.catalog")}</Link>
        <h1>{t("categories.title")}</h1>
        <p className="k-muted">{t("categories.help")}</p>
      </div>
      <button type="button" className={primary} disabled={busy || refreshing || !!editor}
        onClick={() => { setNotice(null); setEditor({ parent: null }); }}>+ {t("categories.add")}</button>
    </header>
    {notice && <div role={notice.error ? "alert" : "status"} className={"k-toast cat-notice" + (notice.error ? " k-toast--error" : "")}>
      {notice.text}
      {notice.stale && <button className={secondary} disabled={refreshing}
        onClick={() => { setEditor(null); setNotice(null); reload(); }}>{t("categories.refresh")}</button>}
    </div>}
    <fieldset className="hub-fieldset cat-layout" aria-busy={busy || refreshing} disabled={busy || refreshing}>
      <fieldset className="hub-fieldset k-card cat-sidebar" disabled={!!editor} aria-label={t("categories.tree")}>
        <div className="k-card-head"><h2>{t("categories.tree")}</h2><span className="k-badge">{rows.length}</span></div>
        <div className="cat-tree">
          <button type="button" className="cat-node" aria-pressed={!current && !unclassified} onClick={() => select("")}>
            <span><HubIcon name="products" />{t("categories.all")}</span><b>{products.length}</b>
          </button>
          {rows.map(row => <button key={row.id} type="button" title={row.path} className="cat-node"
            aria-pressed={row.id === activeId} onClick={() => select(row.id)}>
            <span style={{ paddingLeft: row.ancestry.length * 12 }}>{row.parentId && <span aria-hidden="true">↳</span>}{row.nameKa}</span>
            <b>{row.skuCount}</b>
          </button>)}
          {withoutCategory.length > 0 && <button type="button" className="cat-node" aria-pressed={unclassified} onClick={() => select(unassigned)}>
            <span>{t("categories.unassigned")}</span><b>{withoutCategory.length}</b>
          </button>}
        </div>
        <p className="k-muted">{t("categories.direct")}</p>
        {!!archived.length && <details className="cat-archive">
          <summary>{t("categories.archiveTitle")} ({archived.length})</summary>
          {archived.map(row => <div key={row.id}>
            <span>{row.nameKa}</span>
            {row.parentId && !byId.has(row.parentId)
              ? <small>{t("categories.restoreParent")}</small>
              : <button type="button" className={secondary} onClick={() => void commit({ action: "restore", id: row.id, revision })}>{t("categories.restore")}</button>}
          </div>)}
        </details>}
      </fieldset>
      <section className="k-card cat-detail">
        {editor ? <CategoryEditor editor={editor} rows={rows} revision={revision}
          cancel={() => { setEditor(null); setNotice(null); }} commit={commit} /> : <>
          <h2>{current?.path ?? t(unclassified ? "categories.unassigned" : "categories.all")}</h2>
          {current && <div className="k-actions cat-tools">
            <button className={secondary} onClick={() => { setNotice(null); setEditor({ current, parent: current.parentId }); }}>{t("categories.edit")}</button>
            {current.ancestry.length < 4 &&
              <button className={secondary} onClick={() => { setNotice(null); setEditor({ parent: current.id }); }}>+ {t("categories.child")}</button>}
            {(["up", "down"] as const).map(direction =>
              <button key={direction} title={t(`categories.${direction}`)} aria-label={t(`categories.${direction}`)}
                className={secondary} disabled={direction === "up" ? current.first : current.last}
                onClick={() => void commit({ action: "reorder", id: current.id, direction, revision })}>
                {direction === "up" ? "↑" : "↓"}
              </button>)}
            <button className={danger} disabled={!!blocked} aria-describedby={blocked ? "archive-block" : undefined}
              onClick={() => confirm({
                title: t("categories.archive"), description: t("categories.archiveConfirm").replace("{name}", () => current.nameKa),
                change: { action: "archive", id: current.id, revision }
              })}>{t("categories.archive")}</button>
            {blocked && <span id="archive-block" className="k-muted">{blocked}</span>}
          </div>}
          <AssignProducts key={activeId + revision} scope={scope} current={current} all={products} rows={rows} revision={revision} confirm={confirm} />
        </>}
      </section>
    </fieldset>
    {decision && <AuthDialog title={decision.title} description={decision.description} returnFocus={trigger} onClose={() => setDecision(null)}>
      <div className="auth-dialog-actions">
        <button type="button" className={secondary} onClick={() => setDecision(null)}>{t("auth.cancel")}</button>
        <button type="button" className={decision.change.action === "archive" ? danger : primary}
          onClick={() => void commit(decision.change)}>{t("inventory.confirm")}</button>
      </div>
    </AuthDialog>}
    {reauth && <StrongReauthentication sharedDevice={sharedDevice} returnFocus={trigger}
      onCancel={() => setReauth(false)} onSuccess={() => { setReauth(false); setNotice({ text: t("passkey.reauth_done") }); }} />}
  </div>;
}
