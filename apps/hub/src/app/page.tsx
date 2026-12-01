import { redirect } from "next/navigation";
import { getDb } from "@khidi/db";
import { listLegalEntities, listStorefronts, listEntityRelationships } from "@khidi/entities";
import { listUsersWithMemberships } from "@khidi/auth";
import { formatStaffName, getNavigationForRole, t } from "@khidi/i18n";
import { canViewPrices } from "@khidi/auth";
import { listLatestPrices } from "@khidi/pricing";
import { listSkusWorkspace } from "@khidi/products";
import { listFulfillmentOffice } from "@khidi/fulfillment/office";
import { notificationUnreadCount } from "@khidi/notifications";
import { WorkspaceOverview } from "../components/workspace-overview.tsx";
import { requirePageAuth } from "../lib/session.ts";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const principal = await requirePageAuth();
  if (principal.role === "WAREHOUSE") redirect("/warehouse/tasks");
  const db = getDb();

  const [entities, storefronts, relationships] = await Promise.all([
    listLegalEntities(db),
    listStorefronts(db),
    listEntityRelationships(db)
  ]);
  const admin = principal.role === "ADMIN";
  const users = admin ? await listUsersWithMemberships(db, principal) : [];
  const navigation = getNavigationForRole(principal.role, principal.permissions);

  // "Today": only actionable counts, each linking to the exact filtered list.
  const attention: { text: string; href: string }[] = [];
  const canFulfil = admin || principal.role === "ORDER_MANAGER";
  const [fulfillment, skus, unread] = await Promise.all([
    canFulfil ? listFulfillmentOffice(db, { type: "USER", userId: principal.userId }, true) : Promise.resolve(null),
    canViewPrices(principal) || admin ? listSkusWorkspace(db) : Promise.resolve([]),
    notificationUnreadCount(db, principal.userId)
  ]);
  if (fulfillment?.requests.length) attention.push({ text: t("today.fulfillment").replace("{count}", String(fulfillment.requests.length)), href: "/fulfillment?status=ACTION_REQUIRED" });
  const ready = skus.filter((sku) => sku.lifecycleState === "READY");
  if (canViewPrices(principal) && ready.length) {
    for (const store of storefronts) {
      const priced = new Set((await listLatestPrices(db, { storefrontId: store.id })).filter((row) => row.kind === "SET").map((row) => row.skuId));
      const missing = ready.filter((sku) => !priced.has(sku.id)).length;
      if (missing) attention.push({ text: t("today.missing_prices").replace("{store}", store.name).replace("{count}", String(missing)),
        href: `/prices?storefrontId=${store.id}&missing=no-price&lifecycle=READY` });
    }
  }
  const inReview = admin ? skus.filter((sku) => sku.lifecycleState === "CONTENT_REVIEW").length : 0;
  if (inReview) attention.push({ text: t("today.content_review").replace("{count}", String(inReview)), href: "/products?state=CONTENT_REVIEW" });
  if (unread) attention.push({ text: t("today.notifications").replace("{count}", String(unread)), href: "/notifications" });

  const date = new Intl.DateTimeFormat("ka-GE", { timeZone: "Asia/Tbilisi", day: "numeric", month: "long", year: "numeric" }).format(new Date());
  return <WorkspaceOverview navigation={navigation} name={formatStaffName(principal.fullName).split(/\s+/)[0] ?? ""}
    date={date} entities={entities.length} storefronts={storefronts.length} users={users.length}
    mode={relationships[0]?.mode} admin={admin} attention={attention} />;
}
