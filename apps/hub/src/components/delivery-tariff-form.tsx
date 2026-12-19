"use client";
import { useState } from "react";
import { t } from "@khidi/i18n";
import type { DeliveryTariff } from "@khidi/fulfillment/delivery-tariff";
import { fulfillmentPost } from "./fulfillment-client.ts";

export function DeliveryTariffForm({tariff}:{tariff:DeliveryTariff & {zonal?:unknown}}) {
  const [revision,setRevision] = useState(tariff.revision);
  const [zonal,setZonal]=useState(Boolean(tariff.zonal));
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  return <form className="hub-actions" onSubmit={async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const minor = (name:string) => Math.round(Number(data.get(name)) * 100);
    setBusy(true);
    try {
      const result = await fulfillmentPost("/api/fulfillment", {action:"tariff",
        input:{revision,...(zonal && data.get("confirm") ? {replaceZones:true} : {}),thresholdMinor:minor("threshold"),feeMinor:minor("fee")}}, crypto.randomUUID());
      setRevision(Number(result.revision));setZonal(false);
      setMessage(t("delivery.saved"));
    } catch (error) { setMessage(error instanceof Error ? error.message : t("scanning.error")); }
    finally { setBusy(false); }
  }}>
    <fieldset disabled={busy}><legend>{t(zonal ? "zones.toFlat" : "delivery.tariff")}</legend>
      {zonal && <label><input type="checkbox" name="confirm" required/>{t("zones.confirmFlat")}</label>}
      <label>{t("delivery.threshold")} <input name="threshold" required type="number" min="0" max="21474836.47" step="0.01" defaultValue={tariff.thresholdMinor / 100}/></label>
      <label>{t("delivery.fee")} <input name="fee" required type="number" min="0" max="21474836.47" step="0.01" defaultValue={tariff.feeMinor / 100}/></label>
      <button>{t(zonal?"zones.toFlat":"delivery.publish")}</button>
    </fieldset><span role="status">{message}</span>
  </form>;
}
