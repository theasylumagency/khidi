"use client";
import { useRef, useState } from "react";
import { t } from "@khidi/i18n";
import type { PublicationStatus } from "@khidi/fulfillment/zone-publication";
import { catalogVersion, parseGel, zones, type ZoneDraft } from "@khidi/fulfillment/zone-plan";
import { fulfillmentPost, FulfillmentActionError } from "./fulfillment-client.ts";

type Props={status:PublicationStatus;saved:ZoneDraft;dirty:boolean;unresolved:number;review:()=>void};
const price=(amount:number)=>String(amount/100).replace(".",",")+" ₾";
const local=new Intl.DateTimeFormat("ka-GE",{dateStyle:"short",timeStyle:"short",timeZone:"Asia/Tbilisi"});

export function PublicationPanel({status:{current,connected,history},saved,dirty,unresolved,review}:Props) {
  const dialog=useRef<HTMLDialogElement>(null);
  const pending=useRef<{body:string;key:string}|null>(null);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [threshold,setThreshold]=useState(String(current.thresholdMinor/100));
  const rate=parseGel(threshold);
  const disabled=dirty || unresolved>0 || !saved.revision || connected<2;
  const prices=(fees:ZoneDraft["fees"])=>zones.map(z=>t(`zones.${z}`)+" "+price(fees[z])).join(" · ");
  async function publish(){
    if(disabled || busy || rate===null) return;
    const input={revision:current.revision,draftRevision:saved.revision,catalogVersion,
      thresholdMinor:rate,coverageConfirmed:true,checkoutsTested:true};
    setMessage("");setBusy(true);
    try {
      const body=JSON.stringify(input);
      if(pending.current?.body!==body)pending.current={body,key:crypto.randomUUID()};
      const result=await fulfillmentPost("/api/fulfillment",{action:"zone-publish",input},pending.current.key);
      if(result.revision!==current.revision+1)throw new Error();
      window.location.reload();
    } catch(error) {
      setMessage(error instanceof FulfillmentActionError && error.code==="CONFLICT"?t("zones.conflict"):t("zones.notPublished"));
      setBusy(false);
    }
  }
  return <section className="zp-live">
    <div className="zp-line">
      <div><b>{t("zones.live")} · {current.zonal?prices(current.zonal.fees):price(current.feeMinor)}</b>
        <small>{t("zones.threshold")} · {price(current.thresholdMinor)} · {t("zones.connected")} {connected}</small>
      </div>
      <div className="zp-actions">
        {unresolved>0 && <button onClick={review}>{t("zones.review")} · {unresolved}</button>}
        <button disabled={disabled} onClick={()=>{setMessage("");dialog.current?.showModal();}}>{t("zones.publish")}</button>
      </div>
    </div>
    <small>{connected<2?t("zones.offlineStores"):dirty||!saved.revision?t("zones.saveFirst"):unresolved?t("zones.finishReview"):t("zones.ready")}</small>
    <details><summary>{t("zones.history")}</summary>
      {history.map(row=><div className="zp-change" key={row.revision}>
        <span>#{row.revision} · {local.format(new Date(row.published))}</span>
        <span>{row.fees?prices(row.fees):price(row.feeMinor)} · {t("zones.threshold")} {price(row.thresholdMinor)}</span>
      </div>)}
    </details>
    <dialog ref={dialog} aria-label={t("zones.publish")} onCancel={e=>{if(busy)e.preventDefault();}}>
      <form onSubmit={e=>{e.preventDefault();void publish();}}>
        <h2>{t("zones.publish")} · #{saved.revision}</h2>
        <p>{t("zones.impact")}</p>
        {zones.map(z=><div className="zp-change" key={z}><strong>{t(`zones.${z}`)}</strong>
          <span>{price(current.zonal?.fees[z]??current.feeMinor)} → {price(saved.fees[z])}</span></div>)}
        <label className="zp-change">{t("zones.threshold")} (₾)
          <input inputMode="decimal" value={threshold} maxLength={11} disabled={busy}
            aria-invalid={rate===null} onChange={e=>setThreshold(e.target.value)}/></label>
        <label className="zp-confirm"><input name="areas" type="checkbox" required disabled={busy}/>{t("zones.coverage")}</label>
        <label className="zp-confirm"><input name="tested" type="checkbox" required disabled={busy}/>{t("zones.tested")}</label>
        {message && <p role="alert">{message}</p>}
        <div className="zp-actions"><button type="button" disabled={busy} onClick={()=>dialog.current?.close()}>{t("zones.back")}</button>
          <button className="zp-main" disabled={disabled||busy||rate===null}>{t("zones.confirmPublish")}</button></div>
      </form>
    </dialog>
  </section>;
}
