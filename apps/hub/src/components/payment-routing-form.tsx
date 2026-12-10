"use client";
import { useState } from "react";
import { t } from "@khidi/i18n";
import type { PaymentRouting } from "@khidi/fulfillment/payment-routing";
import { fulfillmentPost } from "./fulfillment-client.ts";

export function PaymentRoutingForm({ store, name, routing }: { store:string; name:string; routing:PaymentRouting }) {
  const [revision, setRevision] = useState(routing.revision);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return <form className="hub-panel" onSubmit={async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const result = await fulfillmentPost("/api/fulfillment", {action:"payment-routing", input:{
        store, revision, card:data.get("card"), applePay:data.get("applePay"), googlePay:data.get("googlePay"),
        bogInstallment:data.has("bogInstallment"), tbcInstallment:data.has("tbcInstallment"),
      }}, crypto.randomUUID());
      setRevision(Number(result.revision));
      setMessage(t("delivery.saved"));
    } catch { setMessage(t("payments.save_error")); }
    finally { setBusy(false); }
  }}>
    <fieldset className="hub-stack" disabled={busy}>
      <legend>{name} · {t("payments.settings")}</legend>
      {(["card","applePay","googlePay"] as const).map(method => <label key={method}>{t(`payments.${method}`)}{" "}
        <select name={method} defaultValue={routing[method]}>
          {method === "card" && <option value="auto">{t("payments.auto")}</option>}
          {(["bog","tbc","off"] as const).map(bank => <option key={bank} value={bank}>{t(`payments.${bank}`)}</option>)}
        </select>
      </label>)}
      {(["bogInstallment","tbcInstallment"] as const).map(bank => <label key={bank}>
        <input type="checkbox" name={bank} defaultChecked={routing[bank]}/> {t(`payments.${bank}`)}
      </label>)}
      <button>{t("delivery.publish")}</button>
    </fieldset>
    <span role="status">{message}</span>
  </form>;
}
