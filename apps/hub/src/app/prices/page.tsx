import Link from "next/link";
import { redirect } from "next/navigation";
import { canEditPrices, canViewPrices } from "@khidi/auth";
import { getDb } from "@khidi/db";
import { listStorefronts } from "@khidi/entities";
import { formatStaffName, t, type TranslationKey } from "@khidi/i18n";
import { assertPriceAccess, listLatestPrices } from "@khidi/pricing";
import { listProductTypes, listSkusWorkspace } from "@khidi/products";
import { getSkuPublicationReview } from "@khidi/publishing";
import { requirePageAuth } from "../../lib/session.ts";
import { PriceWorkspace } from "../../components/price-workspace.tsx";
import { PriceCsv } from "../../components/price-csv.tsx";
import { AutoSubmitSelect } from "../../components/auto-submit-select.tsx";
import "../../components/pricing.css";

export const dynamic = "force-dynamic";
const text = (value: string | string[] | undefined) => typeof value === "string" ? value : "";

export default async function PricesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const principal = await requirePageAuth();
  if (!canViewPrices(principal)) redirect("/?forbidden=1");
  const db = getDb();
  await assertPriceAccess(db, { userId: principal.userId });
  const [stores, products, types, staff, query, entities] = await Promise.all([
    listStorefronts(db), listSkusWorkspace(db), listProductTypes(db), db.query.users.findMany(), searchParams, db.query.legalEntities.findMany()
  ]);
  const store = stores.find((row) => row.id === query.storefrontId) ?? stores[0];
  if (!store) return <section className="k-card"><h1>{t("prices.title")}</h1><p>{t("pricing.empty")}</p></section>;
  const filter = { type: text(query.type), lifecycle: text(query.lifecycle), missing: text(query.missing) };
  const latest = await listLatestPrices(db, { storefrontId: store.id });
  const bySku = new Map(latest.map((row) => [row.skuId, row]));
  const byStaff = new Map(staff.map((row) => [row.id, formatStaffName(row.fullName)]));
  const hasPrice = (skuId: string) => bySku.get(skuId)?.kind === "SET";
  let visible = products.filter((row) => row.lifecycleState !== "ARCHIVED"
    && (!filter.type || row.productTypeKey === filter.type) && (!filter.lifecycle || row.lifecycleState === filter.lifecycle)
    && (filter.missing !== "priced" || hasPrice(row.id)) && (!["no-price", "publish-ready"].includes(filter.missing) || !hasPrice(row.id)));
  if (filter.missing === "publish-ready") {
    const checks = await Promise.all(visible.map(async (row) => ({ id: row.id, review: await getSkuPublicationReview(db, row.id) })));
    const ready = new Set(checks.filter(({ review }) => review.some((row) => row.storefrontId === store.id && row.locale === "ka" && row.publishReady)).map(({ id }) => id));
    visible = visible.filter((row) => ready.has(row.id));
  }
  const pricedCount = visible.filter((row) => hasPrice(row.id)).length;
  const vatIncluded = entities.find((row) => row.id === store.sellerEntityId)?.pricesIncludeVat ?? false;
  const canEdit = canEditPrices(principal);
  const hrefFor = (storefrontId: string) => {
    const params = new URLSearchParams({ storefrontId, ...Object.fromEntries(Object.entries(filter).filter(([, value]) => value)) });
    return `/prices?${params.toString()}`;
  };
  const exportSuffix = filter.lifecycle ? "&lifecycle=" + encodeURIComponent(filter.lifecycle) : "";
  const lifecycleStates = [...new Set(products.map((row) => row.lifecycleState))].filter((state) => state !== "ARCHIVED");

  return <div className="price-page">
    <header className="price-page-head">
      <div>
        <h1>{t("prices.title")}</h1>
        <p>{t("prices.lead")}</p>
      </div>
      {stores.length > 1 ? <nav className="k-segmented" aria-label={t("pricing.store")}>
        {stores.map((row) => <Link key={row.id} href={hrefFor(row.id)} aria-current={row.id === store.id ? "page" : undefined}>{row.name}</Link>)}
      </nav> : null}
    </header>

    <form action="/prices" className="price-page-filters">
      <input type="hidden" name="storefrontId" value={store.id} />
      <AutoSubmitSelect name="missing" label={t("prices.status")} defaultValue={filter.missing}>
        <option value="">{t("prices.status.all")}</option>
        <option value="priced">{t("prices.status.priced")}</option>
        <option value="no-price">{t("prices.status.missing")}</option>
        <option value="publish-ready">{t("prices.status.ready_missing")}</option>
      </AutoSubmitSelect>
      <AutoSubmitSelect name="type" label={t("pricing.type")} defaultValue={filter.type}>
        <option value="">{t("pricing.all")}</option>
        {types.map((row) => <option key={row.id} value={row.key}>{row.nameKa}</option>)}
      </AutoSubmitSelect>
      <AutoSubmitSelect name="lifecycle" label={t("pricing.lifecycle")} defaultValue={filter.lifecycle}>
        <option value="">{t("pricing.all")}</option>
        {lifecycleStates.map((state) => <option key={state} value={state}>{t(`pricing.state.${state}` as TranslationKey)}</option>)}
      </AutoSubmitSelect>
      <noscript><button className="k-btn k-btn--secondary">{t("pricing.filter")}</button></noscript>
    </form>

    <div className="price-page-summary">
      <span><strong>{t("prices.summary").replace("{total}", String(visible.length)).replace("{priced}", String(pricedCount)).replace("{missing}", String(visible.length - pricedCount))}</strong></span>
      <span>{t(vatIncluded ? "prices.vat_rule_included" : "prices.vat_rule_excluded")}</span>
    </div>

    {canEdit ? <details className="price-page-help">
      <summary>{t("prices.how_title")}</summary>
      <ol className="k-steps"><li>{t("prices.how_1")}</li><li>{t("prices.how_2")}</li><li>{t("prices.how_3")}</li><li>{t("prices.how_4")}</li></ol>
    </details> : null}

    <PriceWorkspace key={store.id + JSON.stringify(filter)} storefrontId={store.id} canEdit={canEdit}
      stores={stores.map((row) => ({ id: row.id, label: row.name }))}
      rows={visible.map((row) => { const price = bySku.get(row.id); return {
        skuId: row.id, code: row.internalSku, name: row.displayNameKa ?? row.internalSku, typeName: row.productTypeNameKa === "—" ? "" : row.productTypeNameKa,
        amount: price?.kind === "SET" ? price.basePriceMinor : null, expectedPriceId: price?.id ?? null,
        vatIncluded: price?.vatIncluded ?? null, setAt: price?.setAt.toISOString() ?? null, author: price ? byStaff.get(price.setBy) ?? "" : ""
      }; })} />

    <details className="k-card price-page-csv">
      <summary>{t("prices.csv")}</summary>
      <div className="k-actions" style={{ marginBottom: ".75rem" }}>
        <a className="k-btn k-btn--secondary" href={`/api/prices/csv?storefrontId=${store.id}${exportSuffix}`}>{t("prices.csv_export")}</a>
        <a className="k-btn k-btn--secondary" href={`/api/prices/csv?storefrontId=${store.id}&mode=template${exportSuffix}`}>{t("prices.csv_template")}</a>
      </div>
      {canEdit ? <PriceCsv storefrontId={store.id} /> : null}
    </details>
  </div>;
}
