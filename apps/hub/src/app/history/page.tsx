import Link from "next/link";
import { getDb } from "@khidi/db";
import { auditHistory, inventoryHistory, historyEntities, historyReferences, historySkuByCode, type AuditFilter } from "@khidi/reports/audit";
import { t, formatStaffName, type TranslationKey } from "@khidi/i18n";
import { formatPrice } from "@khidi/pricing/format";
import { formatTbilisiDateTime } from "@khidi/shared";
import { requirePageAuth } from "../../lib/session.ts";
import { DataTable, EmptyRow, Field, Select, TextInput, ButtonLink, LinkTabs } from "../../components/ui/index.ts";
import { DateInput } from "../../components/ui/date-input.tsx";
import "../../components/history.css";

export const dynamic = "force-dynamic";

type Json = Record<string, unknown> | null;
const label = (key: string, fallback: string) => {
  const value = t(key as TranslationKey);
  return value || fallback;
};
const isUuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const MONEY_KEYS = new Set(["basePriceMinor", "amount"]);
/** Shown as human changes; everything else stays under "technical details". */
const CHANGE_KEYS = ["basePriceMinor", "amount", "vatIncluded", "availableToSell", "reserved", "committed", "minimumStock", "lifecycleState",
  "canonicalSlug", "enabled", "status", "quantity", "requestedQuantity", "role", "active", "fullName", "accountingItemId", "accountingName",
  "displayNameKa", "displayName", "mode", "name", "alertState"];

function formatValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (MONEY_KEYS.has(key) && typeof value === "number") return formatPrice(value);
  if (typeof value === "boolean") return t(value ? "history2.yes" : "history2.no");
  if (key === "lifecycleState" && typeof value === "string") return label(`ui.state.${value}`, value);
  if ((key === "alertState" || key === "status") && typeof value === "string") return label(`inventory.status.${value}`, value);
  if (key === "kind" && value === "SET") return t("history2.action.STOREFRONT_PRICE_SET");
  if (key === "kind" && value === "WITHDRAWN") return t("history2.action.STOREFRONT_PRICE_WITHDRAWN");
  if (typeof value === "object") return "…";
  return String(value);
}
/** Internal reason strings written by the domain, shown in Georgian. Free-text reasons pass through. */
const SYSTEM_REASONS: Record<string, TranslationKey> = {
  "availability set": "history2.reason.availability_set", "SKU merged": "pricing.reason_merged", "SKU split": "pricing.reason_split",
  "Admin storefront listing toggle (§4.5)": "history2.reason.listing_toggle", "Admin canonical slug update": "history2.reason.slug_update"
};
const reasonText = (reason: string) => SYSTEM_REASONS[reason] ? t(SYSTEM_REASONS[reason]!) : reason;
function actionText(action: string, after: Json) {
  const base = label(`history2.action.${action}`, action);
  const movement = typeof after?.movementType === "string" ? after.movementType : null;
  return action === "STOCK_MOVEMENT" && movement ? `${base}: ${label(`history2.move.${movement}`, movement)}` : base;
}
function changes(before: Json, after: Json) {
  const rows: { key: string; before: string | null; after: string }[] = [];
  for (const key of CHANGE_KEYS) {
    const a = after?.[key], b = before?.[key];
    if (a === undefined) continue;
    if (before && JSON.stringify(a) === JSON.stringify(b)) continue;
    rows.push({ key, before: before && b !== undefined ? formatValue(key, b) : null, after: formatValue(key, a) });
  }
  return rows;
}

export default async function HistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const principal = await requirePageAuth({ allowedRoles: ["ADMIN", "STOCK_MANAGER"] });
  const db = getDb(), params = await searchParams, admin = principal.role === "ADMIN";
  const view = params.view === "all" ? "all" : "business";
  const productCode = (params.product ?? "").trim().toUpperCase();
  const productSkuId = productCode ? await historySkuByCode(db, principal.userId, productCode) : null;
  const keys = admin ? ["from", "to", "actorType", "actorId", "entityType", "entityId", "entityIdScope", "action", "correlationId", "cursor"] : ["from", "to", "entityIdScope", "cursor"];
  const q = { ...Object.fromEntries(keys.filter((k) => params[k]).map((k) => [k, params[k]!])), ...(admin ? { view } : {}),
    ...(productSkuId ? { skuId: productSkuId } : {}) } as AuditFilter;
  const productMissing = !!productCode && !productSkuId;
  const entities = await historyEntities(db, principal.userId);
  const audit = admin && !productMissing ? await auditHistory(db, principal.userId, q) : null;
  const inventory = !admin && !productMissing ? await inventoryHistory(db, principal.userId, q) : null;
  const cursor = audit?.nextCursor ?? inventory?.nextCursor ?? null;
  const baseParams = Object.fromEntries(Object.entries(params).filter(([k, v]) => k !== "cursor" && v)) as Record<string, string>;
  const hrefWith = (extra: Record<string, string>) => "/history?" + new URLSearchParams({ ...baseParams, ...extra }).toString();

  // Resolve product and storefront references once for the visible page.
  const skuIds = new Set<string>(), storeIds = new Set<string>();
  for (const row of audit?.rows ?? []) {
    if (row.entityType === "sku" && isUuid(row.entityId)) skuIds.add(row.entityId);
    for (const json of [row.beforeJson, row.afterJson] as Json[]) {
      if (isUuid(json?.skuId)) skuIds.add(json.skuId);
      if (isUuid(json?.storefrontId)) storeIds.add(json.storefrontId);
    }
  }
  const refs = await historyReferences(db, principal.userId, { skuIds: [...skuIds], storefrontIds: [...storeIds] });
  const skuById = new Map(refs.products.map((row) => [row.id, row])), storeById = new Map(refs.stores.map((row) => [row.id, row.name]));
  const staff = refs.staff, staffName = new Map(staff.map((row) => [row.id, formatStaffName(row.fullName)]));

  return <div className="history-page">
    <header>
      <h1>{t("history2.title")}</h1>
      <p className="k-muted">{t(admin ? "history2.lead_admin" : "history2.lead_stock")}</p>
    </header>

    {admin ? <LinkTabs label={t("history2.view")} current={view} items={[
      { key: "business", label: t("history2.view.business"), href: hrefWith({ view: "business" }) },
      { key: "all", label: t("history2.view.all"), href: hrefWith({ view: "all" }) }
    ]} /> : null}

    <form className="history-filters" action="/history">
      {admin ? <input type="hidden" name="view" value={view} /> : null}
      <DateInput name="from" label={t("history2.from")} defaultValue={params.from} invalidLabel={t("history2.bad_date")} />
      <DateInput name="to" label={t("history2.to")} defaultValue={params.to} invalidLabel={t("history2.bad_date")} />
      <Field label={t("history2.product")} error={productMissing ? t("history2.product_unknown") : undefined}>
        <TextInput name="product" defaultValue={productCode} placeholder={t("history2.product_placeholder")} style={{ width: "11rem" }} />
      </Field>
      {admin ? <Field label={t("history2.who")}>
        <Select name="actorId" defaultValue={params.actorId ?? ""}>
          <option value="">{t("history2.who_any")}</option>
          {staff.map((row) => <option key={row.id} value={row.id}>{formatStaffName(row.fullName)}</option>)}
        </Select>
      </Field> : null}
      {entities.length > 1 ? <Field label={t("history2.company")}>
        <Select name="entityIdScope" defaultValue={params.entityIdScope ?? ""}>
          <option value="">{t("history2.who_any")}</option>
          {entities.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
        </Select>
      </Field> : null}
      <div className="k-actions">
        <button type="submit" className="k-btn k-btn--primary">{t("history2.show")}</button>
        <ButtonLink href={admin ? `/history?view=${view}` : "/history"} variant="ghost">{t("history2.reset")}</ButtonLink>
      </div>
      {admin ? <details className="history-more" open={!!(params.actorType || params.entityType || params.entityId || params.action || params.correlationId)}>
        <summary>{t("history2.more_filters")}</summary>
        <div className="history-filters">
          <Field label={t("history.actor")}>
            <Select name="actorType" defaultValue={params.actorType ?? ""}>
              <option value="">{t("history2.who_any")}</option>
              {(["USER", "STOREFRONT_SERVICE", "SYSTEM_JOB", "SYSTEM_WORKFLOW"] as const).map((v) => <option key={v} value={v}>{t(`history2.actor.${v}`)}</option>)}
            </Select>
          </Field>
          {(["entityType", "entityId", "action", "correlationId"] as const).map((k) => <Field key={k} label={t(`history.${k}`)}>
            <TextInput name={k} defaultValue={params[k]} maxLength={k === "action" || k === "entityType" ? 100 : 200} className="k-mono" />
          </Field>)}
        </div>
      </details> : null}
    </form>

    {audit || productMissing && admin ? <DataTable label={t("history2.title")} className="history-table">
      <thead><tr>
        <th scope="col">{t("history2.col.time")}</th><th scope="col">{t("history2.col.who")}</th><th scope="col">{t("history2.col.what")}</th>
        <th scope="col">{t("history2.col.object")}</th><th scope="col">{t("history2.col.change")}</th>
      </tr></thead>
      <tbody>
        {(audit?.rows ?? []).map((row) => {
          const before = row.beforeJson as Json, after = row.afterJson as Json;
          const actorType = row.actorType ?? (row.actorUserId ? "USER" : "SYSTEM_WORKFLOW");
          const who = actorType === "USER" ? staffName.get(row.actorUserId ?? row.actorId ?? "") ?? t("history2.unknown_user") : t(`history2.actor.${actorType}` as TranslationKey);
          const skuId = row.entityType === "sku" ? row.entityId : isUuid(after?.skuId) ? after.skuId : isUuid(before?.skuId) ? before.skuId : null;
          const sku = skuId ? skuById.get(skuId) : undefined;
          const storeId = isUuid(after?.storefrontId) ? after.storefrontId : isUuid(before?.storefrontId) ? before.storefrontId : null;
          const diff = changes(before, after);
          return <tr key={row.id}>
            <td className="k-num">{formatTbilisiDateTime(row.createdAt)}</td>
            <td>{who}</td>
            <td><strong>{actionText(row.action, after)}</strong>
</td>
            <td>
              {sku ? <><Link href={`/products/${sku.id}`}>{sku.name ?? sku.code}</Link><div className="k-muted k-mono">{sku.code}</div></>
                : <span>{label(`history2.entity.${row.entityType}`, row.entityType)}</span>}
              {storeId && storeById.get(storeId) ? <div className="k-muted">{storeById.get(storeId)}</div> : null}
            </td>
            <td>
              {diff.length ? <ul className="history-diff">{diff.slice(0, 4).map((d) => <li key={d.key}>
                <span className="k-muted">{label(`history2.field.${d.key}`, d.key)}:</span>{" "}
                {d.before !== null ? <><span className="history-old">{d.before}</span> → </> : null}<strong>{d.after}</strong>
              </li>)}{diff.length > 4 ? <li className="k-muted">{t("history2.more_changes").replace("{count}", String(diff.length - 4))}</li> : null}</ul>
                : <span className="k-muted">{t("history2.no_change")}</span>}
              {row.reason ? <div className="history-reason"><span className="k-muted">{t("history2.reason")}:</span> {reasonText(row.reason)}</div> : null}
              {row.externalDocumentRef ? <div className="history-reason"><span className="k-muted">{t("history2.document")}:</span> {row.externalDocumentRef}</div> : null}
              <details className="history-tech"><summary>{t("history2.technical")}</summary>
                <dl>
                  <div><dt>{t("history.action")}</dt><dd className="k-mono">{row.action}</dd></div>
                  <div><dt>{t("history.entityType")}</dt><dd className="k-mono">{row.entityType} · {row.entityId}</dd></div>
                  {row.actorId ? <div><dt>{t("history.actorId")}</dt><dd className="k-mono">{row.actorId}</dd></div> : null}
                  {row.correlationId ? <div><dt>{t("history2.correlation")}</dt><dd className="k-mono"><Link href={hrefWith({ correlationId: row.correlationId, view: "all" })}>{row.correlationId}</Link></dd></div> : null}
                </dl>
                <div className="history-json">
                  <div><strong>{t("history2.before")}</strong><pre>{JSON.stringify(before, null, 2)}</pre></div>
                  <div><strong>{t("history2.after")}</strong><pre>{JSON.stringify(after, null, 2)}</pre></div>
                </div>
              </details>
            </td>
          </tr>;
        })}
        {!audit?.rows.length ? <EmptyRow colSpan={5}>{t("history2.empty")}</EmptyRow> : null}
      </tbody>
    </DataTable> : <DataTable label={t("history2.title")} className="history-table">
      <thead><tr>
        <th scope="col">{t("history2.col.time")}</th><th scope="col">{t("history2.col.sku")}</th><th scope="col">{t("history2.col.what")}</th>
        <th scope="col" className="k-col-num">{t("history2.col.quantity")}</th><th scope="col">{t("history2.col.effect")}</th><th scope="col">{t("history2.reason")}</th>
      </tr></thead>
      <tbody>
        {(inventory?.rows ?? []).map((row) => {
          const deltas = ([["shelf", row.shelfDelta], ["staging", row.stagingDelta], ["allocated", row.allocatedDelta], ["reserved", row.reservedDelta], ["committed", row.committedDelta]] as const)
            .filter(([, value]) => Number(value) !== 0);
          return <tr key={row.id}>
            <td className="k-num">{formatTbilisiDateTime(row.date)}</td>
            <td><Link href={`/products/${row.skuId}`}>{row.skuName ?? row.sku}</Link><div className="k-muted k-mono">{row.sku} · {row.pool}</div></td>
            <td><strong>{label(`history2.move.${row.movement}`, row.movement)}</strong></td>
            <td className="k-col-num k-num">{row.quantity}</td>
            <td>{deltas.length ? deltas.map(([key, value]) => <span key={key} className="history-delta">{t(`history2.delta.${key}`)} <strong className={Number(value) > 0 ? "k-up" : "k-down"}>{Number(value) > 0 ? "+" : ""}{value}</strong></span>) : "—"}</td>
            <td>{row.reason ? reasonText(row.reason) : "—"}{row.document ? <div className="k-muted">{row.document}</div> : null}</td>
          </tr>;
        })}
        {!inventory?.rows.length ? <EmptyRow colSpan={6}>{productMissing ? t("history2.product_unknown") : t("history2.empty")}</EmptyRow> : null}
      </tbody>
    </DataTable>}

    <div className="k-actions" style={{ justifyContent: "space-between" }}>
      {params.cursor ? <ButtonLink href={hrefWith({})} variant="ghost">{t("history2.newer")}</ButtonLink> : <span />}
      {cursor ? <ButtonLink href={hrefWith({ cursor })} variant="secondary">{t("history2.older")}</ButtonLink> : null}
    </div>
  </div>;
}
