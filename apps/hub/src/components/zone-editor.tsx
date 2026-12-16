"use client";

import { useState, useRef } from "react";
import { t } from "@khidi/i18n";
import { fulfillmentPost, FulfillmentActionError } from "./fulfillment-client.ts";
import {
  destinations, editZones, findDestinations, parseGel, previewCharge, suggestedZone, zoneFor, zones,
  type Destination, type Zone, type ZoneDraft
} from "@khidi/fulfillment/zone-plan";

type Input = {initial: ZoneDraft; thresholdMinor: number};
type Filter = Zone | "all" | "review" | "manual";
type Working = {prices: Record<Zone,string>; overrides: ZoneDraft["overrides"]};
const money = (n: number) => String(n/100).replace(".", ",");
const price = (n: number) => money(n) + " ₾";
const name = (z: Zone | null) => t(`zones.${z ?? "review"}`);
const place = (d: Destination) => d.name === d.area ? d.name : d.name + " · " + d.area;
function working(d: ZoneDraft): Working {
  const {near, standard, difficult} = d.fees;
  return {prices: {near:money(near), standard:money(standard), difficult:money(difficult)}, overrides:d.overrides};
}

async function saveDraft(draft: ZoneDraft, key: string) {
  const response = await fulfillmentPost("/api/fulfillment", {action:"zone-draft", input:draft}, key);
  if(response.revision !== draft.revision + 1) throw new Error(t("scanning.error"));
  return {...draft, revision:draft.revision + 1};
}

export function ZoneEditor(props: Input) {
  return <ZonePlanner {...props} persist={saveDraft}/>;
}

export function ZonePlanner({initial, thresholdMinor, persist, offline = false}: Input & {
  persist:(draft: ZoneDraft, key:string) => Promise<ZoneDraft>; offline?:boolean
}) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(() => working(initial));
  const [undo, setUndo] = useState<Working[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [query,setQuery] = useState("");
  const [picked,setPicked] = useState<string[]>([]);
  const [example,setExample] = useState(destinations[0]!);
  const [subtotal,setSubtotal] = useState("250");
  const [pickup,setPickup] = useState(false);
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState("");
  const [failure,setFailure] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<{body:string; key:string} | null>(null);
  const fees = {near:parseGel(draft.prices.near), standard:parseGel(draft.prices.standard),
    difficult:parseGel(draft.prices.difficult)};
  const invalid = zones.some(z=>fees[z] === null);
  const plan: ZoneDraft | null = invalid ? null : {...saved, overrides:draft.overrides, fees:fees as ZoneDraft["fees"]};
  const current = (d:Destination) => zoneFor(draft.overrides, d.id);
  const feeChanges = zones.filter(z=>fees[z] !== saved.fees[z]);
  const changed = destinations.filter(d=>draft.overrides[d.id] !== saved.overrides[d.id]);
  const count = changed.length + feeChanges.length;
  function matches(d:Destination, f:Filter) {
    return f === "all" || (f === "manual" ? Object.hasOwn(draft.overrides, d.id)
      : f === "review" ? !current(d) : current(d) === f);
  }
  const visible = findDestinations(query).filter(d=>matches(d,filter));
  const marked = new Set(picked);
  const uniform = !invalid && fees.near === fees.standard && fees.near === fees.difficult;
  const amount = parseGel(subtotal);
  const charge = plan && amount !== null ? previewCharge(plan,example.id,amount,thresholdMinor,pickup) : null;
  function update(next: Working) {
    setUndo(stack=>[...stack.slice(-49),draft]);
    setDraft(next);
    setNotice("");
  }
  function move(ids:string[], target:string) {
    if (target === "") return;
    update({...draft, overrides:editZones(draft.overrides, ids, target === "auto" ? null : target as Zone)});
    setPicked([]);
    const first = destinations.find(d=>d.id===ids[0]);
    if (first) setExample(first);
  }
  function chooseFilter(f:Filter) {
    setFilter(f);
    setPicked([]);
  }
  async function save() {
    if (busy || !plan || !count) return;
    setBusy(true);
    setFailure("");
    try {
      const body = JSON.stringify(plan);
      if (pending.current?.body !== body) pending.current = {body, key:crypto.randomUUID()};
      const updated = await persist(plan, pending.current.key);
      pending.current = null;
      setSaved(updated);
      setDraft(working(updated));
      setPicked([]);
      setUndo([]);
      setNotice(t("zones.saved"));
      dialog.current?.close();
    } catch (error) {
      setFailure(offline ? t("zones.localError") : error instanceof FulfillmentActionError &&
        error.code === "CONFLICT" ? t("zones.conflict") : t("scanning.error"));
    } finally { setBusy(false); }
  }
  return <section className="zplan">
    <header className="zp-line">
      <div><h1>{t("zones.title")}</h1><p>{t(offline ? "zones.offline" : "zones.hint")}</p></div>
      <div className="zp-actions">
        <button disabled={!undo.length} onClick={()=>{
          setDraft(undo[undo.length-1]!);setUndo(undo.slice(0,-1));setNotice("");setPicked([]);
        }}>↶ {t("zones.undo")}</button>
        <button className="zp-main" disabled={invalid || !count} onClick={()=>{
          setFailure("");dialog.current?.showModal();
        }}>{t("zones.diff")} ({count})</button>
      </div>
    </header>
    <div className="zp-line zp-status">
      <span>{t("zones.draft")} · {t("zones.version")} {saved.revision} · {t("zones.sample")} ({destinations.length})</span>
      <strong role="status">{notice || (invalid ? t("zones.invalid") : uniform ? t("zones.uniform") : "")}</strong>
    </div>
    <div className="zp-cards">
      {zones.map(z=><div className="zp-card" key={z} data-zone={z} data-active={filter===z}>
        <button aria-pressed={filter===z} onClick={()=>chooseFilter(filter===z?"all":z)}>
          <b><i/>{name(z)}</b>
          <span>{destinations.filter(d=>matches(d,z)).length} {t("zones.settlements")}</span>
        </button>
        <label><input aria-label={name(z)+" (₾)"} inputMode="decimal" maxLength={11}
          value={draft.prices[z]} aria-invalid={fees[z]===null}
          onChange={event=>update({...draft,prices:{...draft.prices,[z]:event.target.value}})}/>₾</label>
      </div>)}
    </div>
    <div className="zp-check">
      <label>{t("zones.check")}<select value={example.id} onChange={e=>setExample(destinations.find(d=>d.id===e.target.value)!)}>
        {destinations.map(d=><option key={d.id} value={d.id}>{place(d)}</option>)}
      </select></label>
      <label>{t("zones.amount")}<input inputMode="decimal" maxLength={11} value={subtotal} aria-invalid={amount===null} onChange={e=>setSubtotal(e.target.value)}/></label>
      <label className="zp-tick"><input type="checkbox" checked={pickup} onChange={e=>setPickup(e.target.checked)}/>{t("zones.pickup")}</label>
      <div aria-live="polite" className="zp-result"><span>{t("zones.fee")} · {pickup ? t("zones.pickup") : name(current(example))}</span>
        <strong>{amount===null || invalid ? t("zones.invalid") : charge===null ? t("zones.noPrice") : charge===0 ? t("zones.free") : price(charge)}</strong>
      </div>
      <div className="zp-result"><span>{t("zones.total")}</span>
        <strong>{amount!==null && charge!==null ? price(amount+charge) : "—"}</strong>
      </div>
    </div>
    <div className="zp-line zp-sub"><span>{t("zones.threshold")} · {price(thresholdMinor)}</span>
      <details><summary>{t("zones.info")}</summary><p>{t("zones.help")}</p><p>{t("zones.post")}</p><p>{t("zones.previewHelp")}</p></details>
    </div>
    <div className="zp-list">
      <div className="zp-line zp-tools">
        <input type="search" aria-label={t("zones.search")} placeholder={t("zones.search")} maxLength={96}
          value={query} onChange={event=>{setQuery(event.target.value);chooseFilter("all");}}/>
        <div className="zp-actions">
          {(["all","review","manual"] as const).map(f=><button key={f} aria-pressed={filter===f}
            onClick={()=>chooseFilter(f)}>{t(`zones.${f}`)} · {findDestinations(query).filter(d=>matches(d,f)).length}</button>)}
        </div>
      </div>
      {!!picked.length && <div className="zp-line zp-batch">
        <strong>{t("zones.selected")} · {picked.length}</strong>
        <div className="zp-actions">
          {zones.map(z=><button key={z} data-zone={z} onClick={()=>move(picked,z)}><i/>{name(z)}</button>)}
          <button onClick={()=>move(picked,"auto")}>{t("zones.reset")}</button>
          <button onClick={()=>setPicked([])}>{t("zones.clear")}</button>
        </div>
      </div>}
      <div className="zp-table">
        <div className="zp-row zp-thead">
          <input type="checkbox" aria-label={t("zones.selectAll")} checked={!!visible.length && picked.length===visible.length}
            disabled={!visible.length} onChange={e=>setPicked(e.target.checked?visible.map(d=>d.id):[])}/>
          <span>{t("zones.place")}</span><span>{t("zones.reason")}</span><span>{t("zones.zone")}</span><span>{t("zones.fee")}</span>
        </div>
        {!visible.length && <p className="zp-empty">{t("zones.empty")}</p>}
        {visible.map(d=>{
          const zone = current(d), auto = suggestedZone(d), manual = Object.hasOwn(draft.overrides,d.id);
          const displayedFee = zone ? fees[zone] : uniform ? fees.near : null;
          return <div key={d.id} className="zp-row zp-data" data-picked={marked.has(d.id)} data-zone={zone??"review"}>
            <input type="checkbox" aria-label={place(d)} checked={marked.has(d.id)}
              onChange={e=>setPicked(e.target.checked?[...picked,d.id]:picked.filter(id=>id!==d.id))}/>
            <button className="zp-place" aria-pressed={example.id===d.id} title={t("zones.check")} onClick={()=>setExample(d)}>
              <strong>{d.name}</strong>
              <small>{[d.area!==d.name ? d.area : null, d.codes?.join(" · "),
                d.historicalCode ? d.historicalCode+" ("+t("zones.legacy")+")" : null].filter(Boolean).join(" · ")}</small>
            </button>
            <div className="zp-reason">{manual ? <><b>{t("zones.manual")}</b><small>{t("zones.suggestion")} · {name(auto)}</small></> : d.reason==="review" ? t(`zones.${d.check}`) : t(`zones.${d.reason}`)}</div>
            <div className="zp-select"><i/><select aria-label={t("zones.zone")+" · "+place(d)}
              value={manual ? zone! : "auto"} onChange={e=>move([d.id],e.target.value)}>
              <option value="auto">{manual ? t("zones.reset")+" · " : ""}{name(auto)}</option>
              {zones.filter(z=>manual || z!==auto).map(z=><option value={z} key={z}>{name(z)}</option>)}
            </select></div>
            <b className="zp-price">{displayedFee!==null ? price(displayedFee) : "—"}</b>
          </div>;
        })}
      </div>
    </div>
    <dialog ref={dialog} aria-label={t("zones.diff")} onCancel={e=>{if(busy)e.preventDefault();}}>
      <h2>{t("zones.diff")} ({count})</h2>
      <p>{t(offline?"zones.offline":"zones.hint")}</p>
      {feeChanges.map(z=><div className="zp-change" key={z}><strong>{name(z)}</strong><span>{price(saved.fees[z])} → {fees[z]===null?"—":price(fees[z]!)}</span></div>)}
      {changed.map(d=>{
        const from = zoneFor(saved.overrides,d.id), to = current(d);
        return <div className="zp-change" key={d.id}><strong>{place(d)}</strong>
          <span>{from ? name(from)+" · "+price(saved.fees[from]) : name(null)} → {to && fees[to]!==null ? name(to)+" · "+price(fees[to]!) : name(null)}
          <small>{t(draft.overrides[d.id]?"zones.manual":"zones.reset")}</small></span>
        </div>;
      })}
      {failure && <p role="alert">{failure}</p>}
      <div className="zp-actions">
        <button disabled={busy} onClick={()=>dialog.current?.close()}>{t("zones.back")}</button>
        <button disabled={busy} onClick={()=>{update(working(saved));setPicked([]);dialog.current?.close();}}>{t("zones.restore")}</button>
        <button className="zp-main" disabled={busy} onClick={()=>void save()}>{t(busy?"zones.saving":offline?"zones.saveOffline":"zones.save")}</button>
      </div>
    </dialog>
  </section>;
}
