"use client";
import {useState} from "react";
import {useRouter} from "next/navigation";
import {t,type TranslationKey} from "@khidi/i18n";
import type {Refund} from "@khidi/fulfillment/delivery-finance";
import {fulfillmentPost} from "./fulfillment-client.ts";
const label=(key:string)=>t(("shipment."+key) as TranslationKey);
export function RefundEditor({request,refunds}:{request:string;refunds:Refund[]}) {
  const router=useRouter(),[busy,setBusy]=useState(false),[error,setError]=useState("");
  async function post(input:Record<string,unknown>){
    setBusy(true);setError("");
    try{await fulfillmentPost("/api/fulfillment",{action:"refund",input:{request,...input}},crypto.randomUUID());router.refresh();}
    catch(e){setError(e instanceof Error?e.message:t("scanning.error"));}finally{setBusy(false);}
  }
  return <details><summary>{label("refunds")}</summary><p>{label("financeHint")}</p>
    {refunds.map(r=><div key={r.id}><strong>{label(r.state)} · {r.amount/100} ₾</strong>{["requested","processing"].includes(r.state) &&
      <form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void post({op:"record",id:r.id,revision:r.revision,state:f.get("state"),reference:f.get("reference")});}}>
        <fieldset disabled={busy}><label>{label("reference")} <input required name="reference" maxLength={150}/></label>
        <select name="state">{(r.state==="requested"?["processing"]:["completed","failed"]).map(k=><option key={k} value={k}>{label(k)}</option>)}</select>
        <button>{label("save")}</button></fieldset></form>}</div>)}
    <form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void post({op:"request",amount:Math.round(Number(f.get("amount"))*100),reason:f.get("reason")});}}>
      <fieldset disabled={busy}><label>{label("amount")} <input name="amount" required type="number" step=".01" min=".01" max="21474836.47"/></label>
      <label>{label("reason")} <input name="reason" maxLength={500} required/></label><button>{label("requested")}</button></fieldset>
    </form>{error&&<p role="alert">{error}</p>}</details>;
}
