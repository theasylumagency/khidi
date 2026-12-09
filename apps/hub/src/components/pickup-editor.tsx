"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { t } from "@khidi/i18n";
import { fulfillmentPost } from "./fulfillment-client.ts";
type Point={id:string;storeId:string;name:string;address:string;hours:string};
export function PickupEditor({stores,points}:{stores:{id:string;name:string}[];points:Point[]}) {
  const router=useRouter(),[busy,setBusy]=useState(false),[error,setError]=useState("");
  async function change(input:Record<string,unknown>){
    setBusy(true);setError("");
    try{await fulfillmentPost("/api/fulfillment",{action:"pickup",input},crypto.randomUUID());router.refresh();}
    catch(e){setError(e instanceof Error?e.message:t("scanning.error"));} finally{setBusy(false);}
  }
  return <details><summary>{t("shipment.pickupLocations")}</summary>
    {points.map(p=><p key={p.id}>{stores.find(s=>s.id===p.storeId)?.name} · {p.name} · {p.address} · {p.hours} <button disabled={busy} onClick={()=>void change({op:"archive",id:p.id})}>{t("shipment.archive")}</button></p>)}
    <form onSubmit={e=>{e.preventDefault();void change({op:"add",...Object.fromEntries(new FormData(e.currentTarget))});}}>
      <fieldset disabled={busy}><label>{t("fulfillment.store")} <select name="store">{stores.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label>{t("shipment.name")} <input required maxLength={120} name="name"/></label>
      <label>{t("shipment.addressLabel")} <input required maxLength={300} name="address"/></label>
      <label>{t("shipment.hours")} <input required maxLength={160} name="hours"/></label>
      <button>{t("shipment.save")}</button></fieldset>
    </form>{error && <p role="alert">{error}</p>}</details>;
}
