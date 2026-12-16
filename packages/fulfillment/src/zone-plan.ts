/** Private planning data. Never use this partial catalog as a storefront service area. */
export const catalogVersion = "ge-pilot-2026-12-16.1";
export const zones = ["near", "standard", "difficult"] as const;
export type Zone = typeof zones[number];
export type ZoneDraft = {
  revision: number;
  catalogVersion: string;
  fees: Record<Zone, number>;
  overrides: Record<string, Zone>;
};
export type Destination = {
  id: string;
  name: string;
  area: string;
  /** Examples for search only. No claim of full street coverage. */
  codes?: readonly string[];
  historicalCode?: string;
} & ({reason:"warehouse" | "scheduled" | "highland"} |
     {reason:"review"; check:"localRoute" | "access" | "homonym"});

/** Stable private keys, not postal codes or courier IDs. See ADR-025 for sources. */
export const destinations: readonly Destination[] = [
  {id:"tbilisi", name:"თბილისი", area:"თბილისი", reason:"warehouse", codes:["0102","0163"]},
  {id:"okami-kaspi", name:"ოკამი", area:"კასპი", reason:"warehouse", historicalCode:"2614"},
  {id:"zestafoni", name:"ზესტაფონი", area:"ზესტაფონი", reason:"warehouse", codes:["2000"]},
  {id:"mtskheta", name:"მცხეთა", area:"მცხეთა", reason:"review", check:"localRoute", codes:["3300"]},
  {id:"mestia", name:"მესტია", area:"მესტია", reason:"highland", codes:["3200"]},
  {id:"kutaisi", name:"ქუთაისი", area:"ქუთაისი", reason:"scheduled", codes:["4600"]},
  {id:"kaspi", name:"კასპი", area:"კასპი", reason:"review", check:"localRoute", codes:["2600"]},
  {id:"saguramo", name:"საგურამო", area:"მცხეთა", reason:"review", check:"localRoute"},
  {id:"natakhtari", name:"ნატახტარი", area:"მცხეთა", reason:"review", check:"localRoute"},
  {id:"chokhatauri", name:"ჩოხატაური", area:"ჩოხატაური", reason:"scheduled", historicalCode:"4900"},
  {id:"bakhmaro", name:"ბახმარო", area:"ჩოხატაური", reason:"review", check:"access", historicalCode:"4900"},
  {id:"ambrolauri", name:"ამბროლაური", area:"ამბროლაური", reason:"highland", codes:["0400"]},
  {id:"oni", name:"ონი", area:"ონი", reason:"highland"},
  {id:"tsageri", name:"ცაგერი", area:"ცაგერი", reason:"highland"},
  {id:"lentekhi", name:"ლენტეხი", area:"ლენტეხი", reason:"highland"},
  {id:"keda", name:"ქედა", area:"ქედა", reason:"highland", codes:["6100"]},
  {id:"shuakhevi", name:"შუახევი", area:"შუახევი", reason:"highland"},
  {id:"khulo", name:"ხულო", area:"ხულო", reason:"highland"},
  {id:"stepantsminda", name:"სტეფანწმინდა", area:"ყაზბეგი", reason:"highland"},
  {id:"batumi", name:"ბათუმი", area:"ბათუმი", reason:"scheduled", codes:["6000"]},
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
  {id:"okami-akhalkalaki", name:"ოკამი", area:"ახალქალაქი", reason:"review", check:"homonym", historicalCode:"0719"},
  {id:"gudauri", name:"გუდაური", area:"ყაზბეგი", reason:"review", check:"access"},
];

const byId = new Map(destinations.map(d => [d.id, d]));
export function suggestedZone(d: Destination): Zone | null {
  switch (d.reason) {
    case "warehouse": return "near";
    case "scheduled": return "standard";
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
    d.name.includes(q) || d.area.includes(q) ||
    d.codes?.some(code => code.startsWith(q)) || d.historicalCode?.startsWith(q)));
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
