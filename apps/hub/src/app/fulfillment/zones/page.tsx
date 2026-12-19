import Link from "next/link";
import { getDb } from "@khidi/db";
import { readZoneDraft } from "@khidi/fulfillment/zone-drafts";
import { publicationStatus } from "@khidi/fulfillment/zone-publication";
import { t } from "@khidi/i18n";
import { requirePageAuth } from "../../../lib/session.ts";
import { ZoneEditor } from "../../../components/zone-editor.tsx";
import "../../../components/zone-editor.css";

export const dynamic = "force-dynamic";

export default async function ZonesPage() {
  const principal = await requirePageAuth({ allowedRoles: ["ADMIN"] });
  const db = getDb();
  const [initial, status] = await Promise.all([
    readZoneDraft(db, {type:"USER", userId:principal.userId}), publicationStatus(db,{type:"USER",userId:principal.userId})
  ]);
  return <>
    <Link href="/fulfillment">← {t("fulfillment.title")}</Link>
    <ZoneEditor initial={initial} thresholdMinor={status.current.thresholdMinor} status={status}/>
  </>;
}
