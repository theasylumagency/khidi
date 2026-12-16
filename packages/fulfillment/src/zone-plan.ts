import directory from "./zone-directory.json" with {type:"json"};
import uplands from "./zone-uplands.json" with {type:"json"};
import postal from "./zone-postcodes.json" with {type:"json"};

/** Bump the version on ANY change to sources, ordering or suggestions (ADR-025). */
export const catalogVersion = "ge-2026-12-16.2";
export const zones = ["near", "standard", "difficult"] as const;
export type Zone = typeof zones[number];
export type ZoneDraft = {
  revision: number;
  catalogVersion: string;
  fees: Record<Zone, number>;
  overrides: Record<string, Zone>;
};
type Evidence = {
  id: string;
  name: string;
  area: string;
  /** Examples for search only. No claim of full street coverage. */
  codes?: readonly string[];
} & ({reason:"warehouse" | "scheduled" | "highland" | "mountain" | "baseline"} |
     {reason:"review"; check:"localRoute" | "access" | "homonym" | "shared" | "mismatch"});

/** Stable private keys, not postal codes or courier IDs. See ADR-025 for sources. */
const routes: readonly Evidence[] = [
  {id:"tbilisi", name:"თბილისი", area:"თბილისი", reason:"warehouse"},
  {id:"okami-kaspi", name:"ოკამი", area:"კასპი", reason:"warehouse"},
  {id:"zestafoni", name:"ზესტაფონი", area:"ზესტაფონი", reason:"warehouse"},
  {id:"mtskheta", name:"მცხეთა", area:"მცხეთა", reason:"review", check:"localRoute"},
  {id:"mestia", name:"მესტია", area:"მესტია", reason:"highland"},
  {id:"kutaisi", name:"ქუთაისი", area:"ქუთაისი", reason:"scheduled"},
  {id:"kaspi", name:"კასპი", area:"კასპი", reason:"review", check:"localRoute"},
  {id:"saguramo", name:"საგურამო", area:"მცხეთა", reason:"review", check:"localRoute"},
  {id:"natakhtari", name:"ნატახტარი", area:"მცხეთა", reason:"review", check:"localRoute"},
  {id:"chokhatauri", name:"ჩოხატაური", area:"ჩოხატაური", reason:"scheduled"},
  {id:"bakhmaro", name:"ბახმარო", area:"ჩოხატაური", reason:"review", check:"access"},
  {id:"ambrolauri", name:"ამბროლაური", area:"ამბროლაური", reason:"highland"},
  {id:"oni", name:"ონი", area:"ონი", reason:"highland"},
  {id:"tsageri", name:"ცაგერი", area:"ცაგერი", reason:"highland"},
  {id:"lentekhi", name:"ლენტეხი", area:"ლენტეხი", reason:"highland"},
  {id:"keda", name:"ქედა", area:"ქედა", reason:"highland"},
  {id:"shuakhevi", name:"შუახევი", area:"შუახევი", reason:"highland"},
  {id:"khulo", name:"ხულო", area:"ხულო", reason:"highland"},
  {id:"stepantsminda", name:"სტეფანწმინდა", area:"ყაზბეგი", reason:"highland"},
  {id:"batumi", name:"ბათუმი", area:"ბათუმი", reason:"scheduled"},
  {id:"kobuleti", name:"ქობულეთი", area:"ქობულეთი", reason:"scheduled"},
  {id:"ozurgeti", name:"ოზურგეთი", area:"ოზურგეთი", reason:"scheduled"},
  {id:"lanchkhuti", name:"ლანჩხუთი", area:"ლანჩხუთი", reason:"scheduled"},
  {id:"poti", name:"ფოთი", area:"ფოთი", reason:"scheduled"},
  {id:"zugdidi", name:"ზუგდიდი", area:"ზუგდიდი", reason:"scheduled"},
  {id:"senaki", name:"სენაკი", area:"სენაკი", reason:"scheduled"},
  {id:"martvili", name:"მარტვილი", area:"მარტვილი", reason:"scheduled"},
  {id:"abasha", name:"აბაშა", area:"აბაშა", reason:"scheduled"},
  {id:"samtredia", name:"სამტრედია", area:"სამტრედია", reason:"scheduled"},
  {id:"terjola", name:"თერჯოლა", area:"თერჯოლა", reason:"review", check:"localRoute"},
  {id:"sachkhere", name:"საჩხერე", area:"საჩხერე", reason:"scheduled"},
  {id:"chiatura", name:"ჭიათურა", area:"ჭიათურა", reason:"scheduled"},
  {id:"tskaltubo", name:"წყალტუბო", area:"წყალტუბო", reason:"scheduled"},
  {id:"gori", name:"გორი", area:"გორი", reason:"scheduled"},
  {id:"khashuri", name:"ხაშური", area:"ხაშური", reason:"scheduled"},
  {id:"kareli", name:"ქარელი", area:"ქარელი", reason:"scheduled"},
  {id:"telavi", name:"თელავი", area:"თელავი", reason:"scheduled"},
  {id:"gurjaani", name:"გურჯაანი", area:"გურჯაანი", reason:"scheduled"},
  {id:"sagarejo", name:"საგარეჯო", area:"საგარეჯო", reason:"scheduled"},
  {id:"sighnaghi", name:"სიღნაღი", area:"სიღნაღი", reason:"scheduled"},
  {id:"kvareli", name:"ყვარელი", area:"ყვარელი", reason:"scheduled"},
  {id:"lagodekhi", name:"ლაგოდეხი", area:"ლაგოდეხი", reason:"scheduled"},
  {id:"borjomi", name:"ბორჯომი", area:"ბორჯომი", reason:"scheduled"},
  {id:"akhaltsikhe", name:"ახალციხე", area:"ახალციხე", reason:"scheduled"},
  {id:"rustavi", name:"რუსთავი", area:"რუსთავი", reason:"scheduled"},
  {id:"marneuli", name:"მარნეული", area:"მარნეული", reason:"scheduled"},
  {id:"bolnisi", name:"ბოლნისი", area:"ბოლნისი", reason:"scheduled"},
  {id:"gardabani", name:"გარდაბანი", area:"გარდაბანი", reason:"scheduled"},
  {id:"dusheti", name:"დუშეთი", area:"დუშეთი", reason:"scheduled"},
  {id:"okami-akhalkalaki", name:"ოკამი", area:"ახალქალაქი", reason:"review", check:"homonym"},
  {id:"gudauri", name:"გუდაური", area:"ყაზბეგი", reason:"review", check:"access"},
];

export type Destination = Evidence & {
  region:string; kind:string; unit?:string;
  /** Partial, current address examples suitable for search only. */
  lookupCodes?:readonly string[];
  highlandHint?:boolean;
};

const evidence = new Map(routes.map(d=>[d.id,d]));
const mountain = new Set<string>(uplands.mountain);
const review = new Set<string>(uplands.review);
const codes:Record<string,string[]> = postal;
const priority = new Map(routes.map((row,index)=>[row.id,index]));
function buildDirectory(): Destination[] {
  const rows:Destination[] = [];
  for (const [area,group] of Object.entries(directory)) {
    for (const fields of group.places) {
      const [id,name,kind,unit] = fields;
      if (!id || !name || !kind) throw new Error("Incomplete settlement reference");
      const d = evidence.get(id);
      if (d && (d.name!==name || d.area!==area)) throw new Error("Check settlement identity");
      // A group with no distinguishing community must have a single explicit assignment.
      const suggestion: Evidence = d ?? (/^ge-\d+-\d+$/.test(id)
        ? {id, name, area, reason:"review",check:"shared"}
        : review.has(id) ? {id,name,area,reason:"review",check:"mismatch"}
        : {id, name, area, reason:mountain.has(id)?"mountain":"baseline"});
      const lookupCodes=codes[id];
      rows.push({...suggestion,region:group.region, kind, unit, lookupCodes,highlandHint:mountain.has(id),
        codes:lookupCodes});
    }
  }
  return rows.sort((a,b)=>(priority.get(a.id)??999)-(priority.get(b.id)??999) ||
    (a.id<b.id?-1:a.id>b.id?1:0));
}
export const destinations:readonly Destination[]=buildDirectory();

// A bounded positional encoding permits an all-country edit in a single 16 KiB
// transaction. The server checks the catalog version and exact length before use.
export function packOverrides(overrides: ZoneDraft["overrides"]) {
  return destinations.map(d=>Object.hasOwn(overrides,d.id)?String(zones.indexOf(overrides[d.id]!)+1):"0").join("");
}
export function unpackOverrides(packed:string):ZoneDraft["overrides"] {
  if (packed.length!==destinations.length || /[^0-3]/.test(packed)) throw new Error("Invalid assignment");
  const overrides:ZoneDraft["overrides"]={};
  destinations.forEach((d,index)=>{if (packed[index]!=="0") overrides[d.id]=zones[Number(packed[index])-1]!;});
  return overrides;
}

const byId = new Map(destinations.map(d => [d.id, d]));
export function suggestedZone(d: Destination): Zone | null {
  switch (d.reason) {
    case "warehouse": return "near";
    case "baseline":
    case "scheduled": return "standard";
    case "mountain":
    case "highland": return "difficult";
    case "review": return null;
  }
}

export function zoneFor(overrides: ZoneDraft["overrides"], id: string): Zone | null {
  const d = byId.get(id);
  if (!d) return null;
  return Object.hasOwn(overrides, id) ? overrides[id]! : suggestedZone(d);
}

/** Even an exact code yields search candidates. A selected settlement identifies the tariff. */
export function findDestinations(query: string, rows = destinations) {
  const tokens = query.toLocaleLowerCase("ka-GE").trim().split(/\s+/u);
  return rows.filter(d => tokens.every(q =>
    d.name.toLowerCase().includes(q) || d.area.includes(q) || d.unit?.includes(q) || d.region.includes(q) || d.kind.includes(q) ||
    d.codes?.some(code => code.startsWith(q))));
}

export function editZones(overrides: ZoneDraft["overrides"], ids: readonly string[], zone: Zone | null) {
  const next = {...overrides};
  for (const id of ids) {
    if (!byId.has(id)) throw new Error("Unknown settlement");
    if (zone === null) delete next[id];
    else next[id] = zone;
  }
  return next;
}

export function parseGel(text: string): number | null {
  const value = text.trim();
  if (!/^\d{1,8}([.,]\d{1,2})?$/.test(value)) return null;
  const [gel, fraction = ""] = value.split(/[.,]/);
  const total = Number(gel) * 100 + Number(fraction.padEnd(2, "0"));
  return total <= 2147483647 ? total : null;
}

/** The working draft must never be used to authorize a live order. */
export function previewCharge(plan: ZoneDraft, id: string, subtotalMinor: number,
  thresholdMinor: number, pickup = false): number | null {
  if (![subtotalMinor, thresholdMinor].every(x => Number.isSafeInteger(x) && x >= 0)) return null;
  if (pickup || subtotalMinor >= thresholdMinor) return 0;
  const zone = zoneFor(plan.overrides, id);
  if (zone && plan.catalogVersion === catalogVersion) return plan.fees[zone];
  const { near, standard, difficult } = plan.fees;
  return near === standard && near === difficult ? near : null;
}

// A local plan carries no permission, actor, publication flag or database revision.
// Always compare it with the draft currently loaded by the authenticated editor.
export function exportZonePlan(draft:ZoneDraft) {
  return JSON.stringify({catalogVersion:draft.catalogVersion,fees:draft.fees,overrides:draft.overrides});
}
export function importZonePlan(text:string,base:ZoneDraft):ZoneDraft {
  if (text.length>131072) throw new Error("Large plan");
  const data:unknown=JSON.parse(text);
  function record(value:unknown):value is Record<string,unknown>{
    return value!==null && typeof value==="object" && !Array.isArray(value);
  }
  if (!record(data) || Object.keys(data).length!==3 || data.catalogVersion!==catalogVersion ||
    !record(data.fees) || Object.keys(data.fees).length!==3 || !record(data.overrides))
    throw new Error("Invalid plan");
  const fees={...base.fees};
  for(const key of zones){
    const value=data.fees[key];
    if(typeof value!=="number" || !Number.isSafeInteger(value) || value<0 || value>2147483647)
      throw new Error("Invalid fee");
    fees[key]=value;
  }
  const overrides:ZoneDraft["overrides"]={};
  for (const [id,zone] of Object.entries(data.overrides)) {
    if (!byId.has(id) || (zone!=="near" && zone!=="standard" && zone!=="difficult"))
      throw new Error("Invalid assignment");
    overrides[id]=zone;
  }
  return {catalogVersion,revision:base.revision,fees,overrides};
}
