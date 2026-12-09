import { getDb } from "@khidi/db";
import { driverAssignments } from "@khidi/fulfillment/shipments";
import { t } from "@khidi/i18n";
import { requirePageAuth } from "../../lib/session.ts";
import { ShipmentEditor } from "../../components/shipment-editor.tsx";

export const dynamic="force-dynamic";
export default async function DriverPage(){
  const principal=await requirePageAuth({allowedRoles:["DRIVER"]});
  const rows=await driverAssignments(getDb(),principal.userId);
  return <section><h1>{t("shipment.driver")}</h1>{!rows.length && <p>{t("shipment.none")}</p>}
    {rows.map(s=><article key={s.id}><h2>{s.ref}</h2><ShipmentEditor request={s.request} pickup={false} driver shipments={[s]}/></article>)}</section>;
}
