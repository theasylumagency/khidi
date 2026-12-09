"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { t, type TranslationKey } from "@khidi/i18n";
import { allowedShipmentStates, type ShipmentState, type Issue } from "@khidi/fulfillment/shipment-model";
import { fulfillmentPost } from "./fulfillment-client.ts";

const label=(key:string)=>t(("shipment."+key) as TranslationKey);
export type DriverOption={id:string;name:string};
export function ShipmentEditor({request,pickup,remaining=[],drivers=[],shipments,driver=false}:{
  request:string;pickup:boolean;remaining?:{item:string;code:string;remaining:number}[];drivers?:DriverOption[];
  shipments:{id:string;revision:number;status:ShipmentState;issue:Issue|null;driver:string|null;items:{name:string;quantity:number}[]}[];driver?:boolean
}) {
  const router=useRouter();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function send(data:Record<string,unknown>){
    setBusy(true);setError("");
    try {await fulfillmentPost("/api/shipments",{request,...data},crypto.randomUUID());router.refresh();}
    catch(e){setError(e instanceof Error?e.message:t("scanning.error"));}
    finally{setBusy(false);}
  }
  const driverField=(selected:string|null)=><label>{label("driverLabel")} <select name="driver" defaultValue={selected??""}>
    <option value="">{label("unassigned")}</option>{drivers.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>;
  return <section><h2>{label("title")}</h2>{error&&<p role="alert">{error}</p>}
    {remaining.length>0 && !driver && <form onSubmit={event=>{
      event.preventDefault();const values=new FormData(event.currentTarget);
      const lines=remaining.map(r=>({item:r.item,quantity:Number(values.get(r.item))})).filter(l=>l.quantity>0);
      if(lines.length) void send({op:"allocate",lines,driver:values.get("driver")||null});
    }}><fieldset disabled={busy}><legend>{label("unallocated")}</legend>
      {remaining.map(r=><label key={r.item}>{r.code} ({r.remaining}) <input name={r.item} type="number" min="0" max={r.remaining} defaultValue="0"/></label>)}
      {!pickup && driverField(null)} <button>{label("allocate")}</button>
    </fieldset></form>}
    {shipments.map(s=>{
      const cmd={shipment:s.id,revision:s.revision};
      const active=["preparing","ready","transit"].includes(s.status);
      return <fieldset key={s.id} disabled={busy}><legend>{label(s.status)}</legend>
        {driver && active && <button type="button" onClick={async()=>{
          try {const result=await fulfillmentPost("/api/shipments",{op:"contact",shipment:s.id},crypto.randomUUID());window.location.assign(String(result.url));}
          catch(e){setError(e instanceof Error?e.message:t("scanning.error"));}
        }}>{label("contact")}</button>}
        <ul>{s.items.map((i,index)=><li key={index}>{i.name} × {i.quantity}</li>)}</ul>
        {s.issue && <p>{label("issue")} · {label(s.issue)}</p>}
        {allowedShipmentStates(s.status,pickup).filter(state=>!driver || (s.status==="preparing" && state==="transit") || (s.status==="transit" && ["delivered","returning"].includes(state))).map(state=>
          <button type="button" key={state} onClick={()=>void send({...cmd,op:"transition",state})}>{label(state)}</button>)}
        {active && <form onSubmit={e=>{e.preventDefault();void send({...cmd,op:"issue",issue:new FormData(e.currentTarget).get("issue")||null,note:new FormData(e.currentTarget).get("note")||""});}}>
          <label>{label("issue")} <select name="issue" defaultValue={s.issue??""}>{["","address","recipient","refused","road","transport","weather","other"].map(k=><option value={k} key={k}>{label(k||"noIssue")}</option>)}</select></label>
          <label>{label("internalNote")} <textarea name="note" maxLength={400}/></label><button>{label("save")}</button></form>}
        {active && !driver && !pickup && <form onSubmit={e=>{e.preventDefault();void send({...cmd,op:"assign",driver:new FormData(e.currentTarget).get("driver")||null});}}>
          {driverField(s.driver)} <button>{label("assign")}</button></form>}
      </fieldset>;
    })}
  </section>;
}
