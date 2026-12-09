"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { t } from "@khidi/i18n";
import { fulfillmentPost } from "./fulfillment-client.ts";
type Item={item:string;code:string;remaining:number;unitPrice:number|null};
export function CancelDeliveryItem({request,lines}:{request:string;lines:Item[]}){
  const router=useRouter(),[selected,setSelected]=useState(""),[quantity,setQuantity]=useState(1),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const item=lines.find(l=>l.item===selected),amount=(item?.unitPrice??0)*quantity;
  if(!lines.some(l=>l.unitPrice!==null))return null;
  return <details><summary>{t("shipment.cancel_item")}</summary><form onSubmit={async e=>{
    e.preventDefault();const form=new FormData(e.currentTarget);
    if(!item || form.get("agree")!=="on")return;
    setBusy(true);setError("");
    try{await fulfillmentPost("/api/shipments",{op:"cancel_item",request,item:item.item,quantity,amount,customerAgreed:true,reason:form.get("reason")},crypto.randomUUID());setSelected("");router.refresh();}
    catch(e){setError(e instanceof Error?e.message:t("scanning.error"));}finally{setBusy(false);}
  }}><fieldset disabled={busy}><label>{t("fulfillment.product")} <select required value={selected} onChange={e=>{setSelected(e.target.value);setQuantity(1);}}>
    <option value="">—</option>{lines.filter(l=>l.unitPrice!==null).map(l=><option key={l.item} value={l.item}>{l.code} ({l.remaining})</option>)}</select></label>
    <label>{t("fulfillment.quantity")} <input type="number" min="1" max={item?.remaining??1} required value={quantity} onChange={e=>setQuantity(Number(e.target.value))}/></label>
    <p>{t("shipment.reduction")} · {amount/100} ₾</p><label>{t("shipment.reason")} <input name="reason" required maxLength={500}/></label>
    <label><input name="agree" type="checkbox" required/> {t("shipment.agreed")}</label>
    <button disabled={!item}>{t("shipment.cancel_item")}</button>{error&&<p role="alert">{error}</p>}
  </fieldset></form></details>;
}
