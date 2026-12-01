import { pendingAccountingMappings } from "@khidi/inventory/accounting";
import { readCatalogEditorial } from "@khidi/products/catalog-v1";
import { CatalogV1Editorial } from "../../../components/catalog-v1-editorial.tsx";
import { TableScroll } from "../../../components/table-scroll.tsx";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@khidi/db";
import { listLegalEntities, listStorefronts } from "@khidi/entities";
import { getCanonicalContentReview, getSkuWithDetails, listProductTypes, listSkuMergeTargets, ALLOWED_LIFECYCLE_TRANSITIONS, type SkuLifecycleState } from "@khidi/products";
import { evidenceFieldOptions, evidenceStrength, listSkuEvidence } from "@khidi/evidence";
import { AppError, formatTbilisiDateTime } from "@khidi/shared";
import { requirePageAuth } from "../../../lib/session.ts";
import { SkuDetailActions } from "../../../components/sku-detail-actions.tsx";
import { PhotoRequestForm } from "../../../components/photo-request-form.tsx";
import { listTaskAssignees } from "@khidi/scanning";
import { formatStaffName, t, type TranslationKey } from "@khidi/i18n";
import { listMediaImageViews, signPrivateMedia } from "@khidi/media";
import { AdminMediaPanel } from "../../../components/admin-media-panel.tsx";
import { EvidenceCapture } from "../../../components/evidence-capture.tsx";
import { EvidenceReview } from "../../../components/evidence-review.tsx";
import { EvidenceRequestForm } from "../../../components/evidence-request-form.tsx";
import { AiJobAction } from "../../../components/ai-job-action.tsx";
import { CanonicalContentEditor } from "../../../components/canonical-content-editor.tsx";
import { SkuMergeForm } from "../../../components/sku-merge-form.tsx";
import { getSkuPublicationReview } from "@khidi/publishing";
import { getSkuCorrectionContext } from "@khidi/products/corrections";
import { SkuAttributionForm, SkuSplitForm } from "../../../components/sku-correction-forms.tsx";
import { canViewPrices } from "@khidi/auth";
import { getCorrectionPriceImpact } from "@khidi/pricing";
import { PriceHistory } from "../../../components/price-history.tsx";
import { ProductPricePanel } from "../../../components/product-price-panel.tsx";
import { accountingConnections } from "@khidi/inventory/accounting-connections";
import { canEditPrices } from "@khidi/auth";
import { listLatestPrices } from "@khidi/pricing";
import "../../../components/pricing.css";

export const dynamic = "force-dynamic";

export default async function SkuDetailPage({
  params
}: {
  params: Promise<{ skuId: string }>;
}) {
  const principal = await requirePageAuth({
    allowedRoles: ["ADMIN", "OPERATOR", "STOCK_MANAGER"]
  });

  const { skuId } = await params;
  const db = getDb();
  const photoAssignees = principal.role === "ADMIN" ? (await listTaskAssignees(db, principal)).filter((user) => user.role === "WAREHOUSE").map((user) => ({ id: user.id, fullName: formatStaffName(user.fullName) })) : [];

  let details: Awaited<ReturnType<typeof getSkuWithDetails>>;
  try {
    details = await getSkuWithDetails(db, skuId);
  } catch (err) {
    if (err instanceof AppError && err.code === "NOT_FOUND") {
      notFound();
    }
    throw err;
  }

  const [entities, allStorefronts, pendingMappings] = await Promise.all([
    listLegalEntities(db),
    listStorefronts(db),
    pendingAccountingMappings(db, skuId)
  ]);

  const {
    sku,
    category,
    productType,
    family,
    identifiers,
    accountingMappings,
    storefrontListings,
    slugHistory,
    bundleComponents,
    labelSpec, intakeHistory
  } = details;

  const storefrontOptions = allStorefronts.map((sf) => {
    const found = storefrontListings.find((l) => l.storefrontId === sf.id);
    return {
      id: sf.id,
      key: sf.key,
      name: sf.name,
      enabled: Boolean(found?.enabled)
    };
  });
  const [images, evidenceView, contentReview, publicationReview, mergeTargets, types] = principal.role === "ADMIN" ? await Promise.all([
    listMediaImageViews(db, principal, { skuId }), listSkuEvidence(db, { userId: principal.userId }, skuId), getCanonicalContentReview(db, skuId),
    getSkuPublicationReview(db, skuId, { details, stores: allStorefronts }), listSkuMergeTargets(db, skuId), listProductTypes(db)
  ]) : [[] as Awaited<ReturnType<typeof listMediaImageViews>>, null, null, [], [], []] as const;
  const typeOptions = types.filter((type) => type.active).map((type) => ({ id: type.id, nameKa: type.nameKa }));
  const approvedKa = contentReview?.approved.find((version) => version.locale === "ka");
  const canUseKaForReady = !!approvedKa && approvedKa.changedFields.length === 0 &&
    contentReview?.versions.find((version) => version.id === approvedKa.id)?.issues.length === 0;
  const editorial=principal.role==="ADMIN" ? await readCatalogEditorial(db,skuId) : undefined;
  const correction=principal.role==="ADMIN"?await getSkuCorrectionContext(db,skuId):null;
  const priceImpact = correction ? await getCorrectionPriceImpact(db, { userId: principal.userId }, skuId,
    [...new Set([...mergeTargets.map((row) => row.id), ...correction.targets.map((row) => row.id)])]) : { sourcePrices: [], pricedStorefrontsBySku: {} };
  const sourceEvidence=correction?.evidenceItems.map((item)=>({id:item.id,claimSkuId:item.claimSkuId??item.skuId,
    label:t(`evidence.type.${item.type}` as TranslationKey)+" · "+Object.entries(item.claims).map(([key,value])=>key+": "+String(value)).join(", ")
      +" · "+t(`evidence.status.${item.status}` as TranslationKey)}))??[];
  const sourcePhotos=images.map((image)=>({id:image.id,skuId,verified:image.status==="VERIFIED",
    label:t("evidence.photo")+" · "+t(`media.slot.${image.slot}` as TranslationKey)+" · "+(image.sortOrder+1)}));

  const showPrices = canViewPrices(principal);
  const [latestPrices, staff] = showPrices ? await Promise.all([listLatestPrices(db, { skuId }), db.query.users.findMany()]) : [[], []];
  const staffNames = new Map(staff.map((row) => [row.id, formatStaffName(row.fullName)]));
  const priceStores = allStorefronts.map((store) => {
    const latest = latestPrices.find((row) => row.storefrontId === store.id);
    return { storefrontId: store.id, name: store.name, expectedPriceId: latest?.id ?? null,
      defaultVat: entities.find((entity) => entity.id === store.sellerEntityId)?.pricesIncludeVat ?? false,
      current: latest?.kind === "SET" ? { amount: latest.basePriceMinor!, vatIncluded: latest.vatIncluded, setAt: latest.setAt.toISOString(),
        author: staffNames.get(latest.setBy) ?? "" } : null };
  });
  const connections = accountingConnections();
  const anyAccountingConnected = entities.some((entity) => connections.has(entity.id));
  const productName = sku.displayNameKa ?? sku.modelCode ?? sku.internalSku;
  const identityBadge = sku.identityConfidence === "HIGH" ? "k-badge--ok" : sku.identityConfidence === "CONFLICT" ? "k-badge--danger" : sku.identityConfidence === "MEDIUM" ? "k-badge--info" : "k-badge--warn";
  const isAdmin = principal.role === "ADMIN";
  const navItems: [string, TranslationKey][] = [
    ...(showPrices ? [["prices", "product.nav.prices"] as [string, TranslationKey]] : []),
    ...(isAdmin ? [["sales", "product.nav.sales"], ["admin", "product.nav.admin"], ["photos", "product.nav.photos"], ["content", "product.nav.content"], ["evidence", "product.nav.evidence"]] as [string, TranslationKey][] : []),
    ["details", "product.nav.details"], ["accounting", "product.nav.accounting"]
  ];

  return (
    <div className="product-page">
      <div className="product-toolbar">
        <Link href="/products" className="k-btn k-btn--ghost">← {t("product.back")}</Link>
        <Link href={`/products/${sku.id}/label`} className="k-btn k-btn--secondary">{t("product.print_label")}</Link>
      </div>

      <section className="k-card product-head">
        <div>
          <div className="k-actions">
            <span className="k-badge k-mono">{sku.internalSku}</span>
            <span className={sku.lifecycleState === "READY" ? "k-badge k-badge--ok" : "k-badge k-badge--warn"}>{t(`ui.state.${sku.lifecycleState}` as TranslationKey)}</span>
            <span className={"k-badge " + identityBadge}>{t(`product.identity.${sku.identityConfidence}` as TranslationKey)}</span>
          </div>
          <h1>{productName}</h1>
          {sku.displayNameEn ? <div className="product-head-en">{sku.displayNameEn}</div> : null}
          <dl className="product-meta">
            <div><dt>{t("product.category")}</dt><dd>{category?.nameKa ?? "—"}</dd></div>
            <div><dt>{t("product.type")}</dt><dd>{productType?.nameKa ?? "—"}</dd></div>
            {family ? <div><dt>{t("product.family")}</dt><dd>{family.code} — {family.titleKa}</dd></div> : null}
            <div><dt>{t("product.slug")}</dt><dd>{sku.canonicalSlug ? <span className="k-mono">{sku.canonicalSlug}</span> : <span className="k-muted">{t("product.slug_pending")}</span>}</dd></div>
          </dl>
          {sku.searchAliasesKa.length > 0 ? <p className="k-muted" style={{ marginTop: ".75rem" }}>{t("product.aliases")}: {sku.searchAliasesKa.join(", ")}</p> : null}
        </div>
        <div className="product-label" aria-label={t("product.label_preview").replace("{width}", String(labelSpec.widthMm)).replace("{height}", String(labelSpec.heightMm))}>
          <div className="k-muted" style={{ marginBottom: ".35rem" }}>{t("product.label_preview").replace("{width}", String(labelSpec.widthMm)).replace("{height}", String(labelSpec.heightMm))}</div>
          <div style={{ display: "flex", justifyContent: "space-between", gap: ".5rem" }}>
            <div><div className="k-mono" style={{ fontWeight: 800 }}>{sku.internalSku}</div><div style={{ fontSize: ".72rem", marginTop: ".2rem" }}>{sku.displayNameKa ?? sku.modelCode}</div></div>
            <div className="product-label-svg" style={{ width: "56px", height: "56px", flexShrink: 0 }} dangerouslySetInnerHTML={{ __html: labelSpec.qrSvg }} />
          </div>
          <div className="product-label-svg" style={{ marginTop: ".5rem", height: "36px" }} dangerouslySetInnerHTML={{ __html: labelSpec.code128Svg }} />
        </div>
      </section>

      <nav className="product-nav" aria-label={t("product.nav")}>
        {navItems.map(([id, label]) => <a key={id} href={`#${id}`}>{t(label)}</a>)}
      </nav>

      {showPrices ? <ProductPricePanel skuId={skuId} productName={`${sku.internalSku} · ${productName}`} stores={priceStores}
        canEdit={canEditPrices(principal)} admin={isAdmin} archived={sku.lifecycleState === "ARCHIVED"}
        history={<PriceHistory skuId={skuId} userId={principal.userId} storefronts={allStorefronts} />} /> : null}

      {isAdmin ? <section className="k-card" id="sales">
        <div className="k-card-head"><h2>{t("product.sales_title")}</h2><span className="k-muted">{t("product.sales_lead")}</span></div>
        {publicationReview.length ? <div className="k-table-wrap"><table className="k-table">
          <thead><tr><th scope="col">{t("publishing.storefront")}</th><th scope="col">{t("content.locale")}</th>
            <th scope="col">{t("users.status")}</th><th scope="col">{t("product.sales_missing")}</th><th scope="col" className="k-col-num">{t("product.sales_stock")}</th></tr></thead>
          <tbody>{publicationReview.map((row) => {
            const reasons = row.blockingReasons.filter((reason) => !(reason === "COMPONENT_NOT_READY" && !sku.isComposedBundle && row.blockingReasons.includes("SKU_NOT_READY")));
            return <tr key={`${row.storefrontId}:${row.locale}`}>
              <th scope="row">{row.storefrontName}</th><td>{row.locale.toUpperCase()}</td>
              <td><div className="k-actions">
                <span className={row.publishReady ? "k-badge k-badge--ok" : "k-badge"}>{t(row.publishReady ? "product.sales_visible" : "product.sales_hidden")}</span>
                <span className={row.sellable ? "k-badge k-badge--ok" : "k-badge k-badge--warn"}>{t(row.sellable ? "product.sales_sellable" : "product.sales_not_sellable")}</span>
              </div></td>
              <td>{reasons.length ? <ul style={{ margin: 0, paddingLeft: "1.1rem", fontSize: ".84rem" }}>{reasons.map((reason) => <li key={reason}>{t(`publishing.blocker.${reason}` as TranslationKey) || reason}</li>)}</ul>
                : <span className="k-muted">{t("product.sales_nothing_missing")}</span>}</td>
              <td className="k-col-num"><Link href={`/inventory?storefrontId=${row.storefrontId}&skuId=${skuId}`}>{row.availableToSell}</Link></td>
            </tr>;
          })}</tbody>
        </table></div> : <p className="k-muted">{t("publishing.no_storefronts")}</p>}
      </section> : null}
      {isAdmin ? (
        <section className="k-card" id="admin">
          <h2>{t("product.admin_title")}</h2>
          <SkuDetailActions
            part="status"
            skuId={sku.id}
            lifecycleState={sku.lifecycleState}
            identityConfidence={sku.identityConfidence}
            identityKind={sku.identityKind}
            canUseKaForReady={canUseKaForReady}
            nextStates={(ALLOWED_LIFECYCLE_TRANSITIONS[sku.lifecycleState as SkuLifecycleState] ?? []).filter((state) => state !== "READY" && state !== "ACCOUNTING_MAPPING_REQUIRED")}
            canonicalSlug={sku.canonicalSlug}
            entities={entities}
            storefronts={storefrontOptions}
          />
        </section>
      ) : null}
      {isAdmin ? (
        <div id="photos" className="hub-stack">
          <AdminMediaPanel skuId={skuId} images={images} assignees={photoAssignees} />
          <section className="hub-panel"><PhotoRequestForm skuId={skuId} assignees={photoAssignees} /></section>
        </div>
      ) : null}
      <div id="content" className="hub-stack">
      {editorial && <CatalogV1Editorial item={editorial} />}
      {contentReview ? <CanonicalContentEditor skuId={skuId} review={contentReview} archived={sku.lifecycleState === "ARCHIVED"} /> : null}
      </div>
      {sku.mergedIntoSkuId ? <p><Link href={`/products/${sku.mergedIntoSkuId}`}>{t("merge.survivor_link")}</Link></p> : null}
      {sku.mergedUndeterminedFields.length?<p role="status">{t("correction.merged_unknowns")}: {sku.mergedUndeterminedFields.map((key)=>
        evidenceFieldOptions(productType).find((field)=>field.key===key)?.label??key).join(", ")}</p>:null}
      {sku.splitBasisUnverified?<p role="status">{t("correction.split_unverified")}</p>:null}
      {correction?<SkuMergeForm sourceSkuId={skuId} candidates={mergeTargets} priceImpact={priceImpact} records={correction.samenessRecords.map((record)=>({
        id:record.id,otherSkuId:record.skuId===skuId?record.comparisonSkuId!:record.skuId,
        label:record.createdAt.toLocaleString("ka-GE",{timeZone:"Asia/Tbilisi"})+" · "+record.notes
      }))}/>:null}
      {correction && productType && sku.lifecycleState!=="ARCHIVED"?<SkuSplitForm sourceSkuId={skuId} priceImpact={priceImpact}
        targets={correction.targets.map((target)=>({id:target.id,label:target.internalSku}))}
        fields={evidenceFieldOptions(productType).filter((field)=>field.observable||productType.distinguishingAttributes.includes(field.key))}
        evidence={sourceEvidence} locales={[...new Set(contentReview?.versions.map((version)=>version.locale)??[])]}
        photos={[...sourcePhotos,...(evidenceView?.comparisonPhotos??[]).map((photo)=>({
          id:photo.imageId,skuId:photo.skuId,verified:true,label:photo.internalSku+" · "+t(`media.slot.${photo.slot}` as TranslationKey)
        }))]}/>:null}
      {correction?.splitTargets.length?<section className="hub-panel">
        <p>{correction.splitTargets.map((target)=><Link key={target.id} href={`/products/${target.id}`}>{target.internalSku} </Link>)}</p>
        <SkuAttributionForm sourceSkuId={skuId} targets={correction.splitTargets.map((target)=>({id:target.id,label:target.internalSku}))}
          assets={[...sourceEvidence.map((item)=>({...item,kind:"EVIDENCE" as const})),
            ...sourcePhotos.map((item)=>({...item,kind:"IMAGE" as const}))]}/>
      </section>:null}
      {principal.role === "ADMIN" && intakeHistory.length ? <details><summary>{t("merge.intake_history")}</summary>
        <ul>{intakeHistory.map((intake) => <li key={intake.id}>
          <Link href={`/intakes/${intake.id}/review`}>{intake.scannedAt.toLocaleString("ka-GE", { timeZone: "Asia/Tbilisi" })}</Link>
        </li>)}</ul>
      </details> : null}
      {evidenceView ? <section className="hub-panel hub-stack" id="evidence">
        <h2>{t("evidence.items")}</h2>
        {sku.reverificationRequired ? <p role="status">{t("evidence.reverification")}</p> : null}
        {evidenceView.comparisons.length ? <p>{t("evidence.duplicate_warning")} {evidenceView.comparisons.map((item) => item.internalSku).join(", ")}</p> : null}
        <EvidenceCapture skuId={sku.id} fields={evidenceFieldOptions(productType)}
          distinguishing={productType?.distinguishingAttributes??[]}
          intakes={correction?.intakeChoices.map((intake)=>({id:intake.id,label:intake.scannedAt.toLocaleString("ka-GE",{timeZone:"Asia/Tbilisi"})
            +" · "+(intake.codes[0]||t("scanning.no_barcode"))}))}
          comparisons={evidenceView.comparisonPhotos.map((photo) => ({ ...photo,
            label: `${t(`media.slot.${photo.slot}` as TranslationKey)} · ${photo.sortOrder + 1}` }))}
          replaceable={evidenceView.items.filter((item) => item.skuId === skuId && item.status === "ACCEPTED").map((item) => ({ id: item.id,
            label: `${t(`evidence.type.${item.type}` as TranslationKey)} · ${item.documentNumber ?? item.id.slice(-8)}` }))}
          images={images.map((image) => ({ id: image.id, verified: image.status === "VERIFIED",
            label: `${t(`media.slot.${image.slot}` as TranslationKey)} · ${image.sortOrder + 1}` }))} />
        <EvidenceReview skuId={sku.id} kind={sku.identityKind} productTypes={typeOptions} productTypeId={sku.productTypeId}
          editableType={!["READY", "ARCHIVED"].includes(sku.lifecycleState)} fields={evidenceView.fields}
          fieldOptions={evidenceFieldOptions(productType)}
          distinguishing={productType?.distinguishingAttributes ?? []}
          incomingComparisons={evidenceView.incomingComparisons}
          photoUrls={Object.fromEntries(images.map((image) => [image.id, image.previewUrl]))}
          items={evidenceView.items.map((item) => ({ ...item, strength: evidenceStrength(item),
            attachmentUrl: item.privateStorageKey ? signPrivateMedia(principal.userId, item.id, "evidence", 0) : null,
            comparisonPhotoUrl: item.comparisonImageId ? signPrivateMedia(principal.userId, item.comparisonImageId, "raw", 0) : null,
            privateStorageKey: undefined, privateSha256: undefined }))} />
        <EvidenceRequestForm skuId={sku.id} assignees={photoAssignees} />
        <AiJobAction skuId={sku.id} />
        <Link href="/evidence/jobs">{t("evidence.ai_jobs")}</Link>
        <Link href="/evidence/missing">{t("evidence.missing")}</Link>
      </section> : null}


      <div className="product-grid" id="details">
        <section className="k-card">
          <h2>{t("product.units_title")}</h2>
          <dl className="product-kv">
            <div><dt>{t("product.unit.power")}</dt><dd>{sku.powerKw ?? "—"} kW{sku.unitSourceStringsJson?.power_kw ? <div className="k-muted">{t("product.unit.source").replace("{source}", String(sku.unitSourceStringsJson.power_kw))}</div> : null}</dd></div>
            <div><dt>{t("product.unit.displacement")}</dt><dd>{sku.engineDisplacementCm3 ?? "—"} cm³</dd></div>
            <div><dt>{t("product.unit.width")}</dt><dd>{sku.workingWidthMm ?? "—"} mm</dd></div>
            <div><dt>{t("product.unit.depth")}</dt><dd>{sku.workingDepthMm ?? "—"} mm</dd></div>
            <div><dt>{t("product.unit.weight")}</dt><dd>{sku.weightKg ?? "—"} kg</dd></div>
          </dl>
        </section>
        <section className="k-card">
          <h2>{t("product.attributes_title")}</h2>
          {Object.keys(sku.typeAttributesJson).length === 0 ? <p className="k-muted">{t("product.attributes_empty")}</p> : <dl className="product-kv">
            {Object.entries(sku.typeAttributesJson).map(([key, entry]) => <div key={key}>
              <dt>{evidenceFieldOptions(productType).find((field) => field.key === key)?.label ?? key}</dt>
              <dd>{entry.value === null || entry.value === undefined ? <span className="k-muted">{t("product.unknown")}</span> : typeof entry.value === "boolean" ? t(entry.value ? "product.yes" : "product.no") : String(entry.value)}{" "}
                <span className={entry.status === "VERIFIED" ? "k-badge k-badge--ok" : "k-badge"}>{t(`product.attr_status.${entry.status}` as TranslationKey)}</span></dd>
            </div>)}
          </dl>}
        </section>
        {(sku.isComposedBundle || sku.isKit) ? <section className="k-card">
          <h2>{t(sku.isComposedBundle ? "product.bundle_title" : "product.kit_title")}</h2>
          <ul style={{ margin: 0, paddingLeft: "1.2rem", fontSize: ".86rem" }}>
            {sku.isComposedBundle ? bundleComponents.map((comp) => <li key={comp.componentSkuId}>
              <Link href={`/products/${comp.componentSkuId}`} className="k-mono">{comp.componentInternalSku}</Link> — {comp.componentDisplayNameKa} × <strong>{comp.quantity}</strong>
            </li>) : (sku.kitComponentsJson ?? []).map((item, idx) => <li key={idx}>{item.nameKa} × <strong>{item.quantity}</strong></li>)}
          </ul>
        </section> : null}
      </div>

      <div className="product-grid" id="accounting">
        <section className="k-card">
          <h2>{t("accounting.title")}</h2>
          <p className={anyAccountingConnected ? "accounting-mode is-connected" : "accounting-mode"}>
            {t(anyAccountingConnected ? "accounting.mode_connected_note" : "accounting.none_connected")}</p>
          {entities.filter((entity) => pendingMappings.has(entity.id)).map((entity) =>
            <p key={entity.id} className="k-toast k-toast--error">{t("accounting.pending")} · {entity.legalName}</p>)}
          {accountingMappings.length === 0 ? <p className="k-muted">{t("accounting.help")}</p> : <dl className="product-kv">
            {accountingMappings.map((m) => <div key={m.id}>
              <dt>{m.legalEntityName}{connections.has(m.legalEntityId) ? <> <span className="k-badge k-badge--info">{t("accounting.connected")}</span></> : null}</dt>
              <dd><span className="k-mono">{m.accountingItemId}</span> <span className={m.active ? "k-badge k-badge--ok" : "k-badge"}>{t(m.active ? "product.mapping_active" : "product.mapping_inactive")}</span>
                <div className="k-muted">{m.accountingName}</div>{m.sharedAccountingItem ? <div className="k-muted">{t("correction.shared_accounting")}</div> : null}</dd>
            </div>)}
          </dl>}
          {isAdmin ? <div style={{ marginTop: ".75rem" }}><SkuDetailActions part="accounting" accountingConnected={anyAccountingConnected}
            skuId={sku.id} lifecycleState={sku.lifecycleState} identityConfidence={sku.identityConfidence} identityKind={sku.identityKind}
            canUseKaForReady={canUseKaForReady} nextStates={[]} canonicalSlug={sku.canonicalSlug} entities={entities} storefronts={storefrontOptions} /></div> : null}
        </section>

        <section className="k-card">
          <h2>{t("product.identifiers_title")}</h2>
          <dl className="product-kv">
            {identifiers.map((idRow) => <div key={idRow.id}>
              <dt>{t(`product.idtype.${idRow.identifierType}` as TranslationKey) || idRow.identifierType}</dt>
              <dd><span className="k-mono">{idRow.value}</span> <span className={idRow.hasCollision ? "k-badge k-badge--danger" : "k-badge k-badge--ok"}>{t(idRow.hasCollision ? "product.identifier_collision" : "product.identifier_ok")}</span></dd>
            </div>)}
          </dl>
          <h3 style={{ marginTop: "1rem" }}>{t("product.slug_history")}</h3>
          {slugHistory.length === 0 ? <p className="k-muted">{t("product.slug_history_empty")}</p> : <ul style={{ margin: 0, paddingLeft: "1.2rem", fontSize: ".84rem" }}>
            {slugHistory.map((h) => <li key={h.id}><span className="k-mono">{h.oldSlug}</span> <span className="k-muted">{t("product.slug_changed_at").replace("{date}", formatTbilisiDateTime(new Date(h.changedAt)))}</span></li>)}
          </ul>}
        </section>
      </div>
    </div>
  );
}
