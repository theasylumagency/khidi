"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { t,type TranslationKey } from "@khidi/i18n";
import type { Change } from "@khidi/fulfillment/delivery-changes";
import { fulfillmentPost } from "./fulfillment-client.ts";
const label=(key:string)=>t(("shipment."+(key==="address"||key==="contact"?"change_"+key:key)) as TranslationKey);
export function DeliveryChangeReview({request,changes}:{request:string;changes:Change[]}) {
  const router=useRouter(),[error,setError]=useState(""),[busy,setBusy]=useState(false);
  if(!changes.length)return null;
  return <section><h2>{label("changes")}</h2>{error&&<p role="alert">{error}</p>}
    {changes.map(change=><div key={change.id}><p>{label(change.kind)} · {label(change.state)}</p>
      {["submitted","reviewing","contact"].includes(change.state)&&<form onSubmit={async e=>{
        e.preventDefault();const form=new FormData(e.currentTarget);setBusy(true);setError("");
        try{await fulfillmentPost("/api/shipments",{op:"review_change",request,id:change.id,revision:change.revision,
          state:form.get("state"),reason:form.get("reason")},crypto.randomUUID());router.refresh();}
        catch(e){setError(e instanceof Error?e.message:t("scanning.error"));}finally{setBusy(false);}
      }}><fieldset disabled={busy}><legend>{label("changes")}</legend><select name="state" aria-label={label("changes")}>
        {["reviewing","contact","replacement","declined"].filter(s=>s!==change.state).map(s=><option key={s} value={s}>{label(s)}</option>)}
      </select><label>{label("reason")} <input name="reason" required maxLength={500}/></label><button>{label("save")}</button></fieldset></form>}
    </div>)}</section>;
}
