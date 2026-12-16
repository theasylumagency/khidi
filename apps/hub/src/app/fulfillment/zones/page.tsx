import Link from "next/link";
import { getDb } from "@khidi/db";
import { readZoneDraft } from "@khidi/fulfillment/zone-drafts";
import { readDeliveryTariff } from "@khidi/fulfillment/delivery-tariff";
import { t } from "@khidi/i18n";
import { requirePageAuth } from "../../../lib/session.ts";
import { ZoneEditor } from "../../../components/zone-editor.tsx";
import "../../../components/zone-editor.css";

export const dynamic = "force-dynamic";

export default async function ZonesPage() {
  const principal = await requirePageAuth({ allowedRoles: ["ADMIN"] });
  const db = getDb();
  const [initial, tariff] = await Promise.all([
    readZoneDraft(db, {type:"USER", userId:principal.userId}), readDeliveryTariff(db)
  ]);
  return <>
    <Link href="/fulfillment">← {t("fulfillment.title")}</Link>
    <ZoneEditor initial={initial} thresholdMinor={tariff.thresholdMinor}/>
  </>;
}
