import { expect, it } from "vitest";
import { catalogVersion, exportZonePlan, importZonePlan, destinations, editZones, findDestinations, parseGel, previewCharge,
  suggestedZone, zoneFor, type ZoneDraft } from "./zone-plan.ts";

const plan: ZoneDraft = { revision:0, catalogVersion, fees:{near:500, standard:1200, difficult:2200}, overrides:{} };

it("keeps the three bases distinct from similarly named settlements and isolates review rows", () => {
  expect(new Set(destinations.map(d=>d.id)).size).toBe(destinations.length);
  expect(destinations.filter(d=>suggestedZone(d)==="near").map(d=>d.id)).toEqual(["tbilisi","okami-kaspi","zestafoni"]);
  expect(destinations.filter(d=>d.reason==="highland" && suggestedZone(d)==="difficult")).toHaveLength(9);
  expect(destinations.filter(d=>suggestedZone(d)==="difficult")).toHaveLength(1764);
  expect(destinations.filter(d=>suggestedZone(d)==="standard")).toHaveLength(1925);
  expect(destinations.filter(d=>!suggestedZone(d))).toHaveLength(41);
  expect(destinations).toHaveLength(3733);
  expect(new Set(destinations.map(d=>d.region)).size).toBe(11);
  expect(new Set(destinations.map(d=>d.area)).size).toBe(64);
  expect(destinations.filter(d=>d.codes?.length)).toHaveLength(83);
  expect(findDestinations("3300").map(d=>d.id)).toEqual(expect.arrayContaining(["mtskheta","saguramo","natakhtari"]));
  expect(findDestinations("0700 ოკამი").map(d=>d.id)).toEqual(["okami-akhalkalaki"]);
  expect(findDestinations("2600 ოკამი").map(d=>d.id)).toEqual(["okami-kaspi"]);
  expect(findDestinations("ბეღლევი ზესტაფონი")).toHaveLength(2);
  expect(findDestinations("ბეღლევი ბოსლევი")).toHaveLength(1);
  expect(findDestinations("ოკამი").map(d=>d.id)).toEqual(["okami-kaspi","okami-akhalkalaki"]);
  expect(findDestinations("კასპი ოკამი").map(d=>d.id)).toEqual(["okami-kaspi"]);
  expect(findDestinations("4900").map(d=>d.id)).toEqual(["chokhatauri","bakhmaro"]);
  expect(findDestinations("0102").map(d=>d.id)).toEqual(["tbilisi"]);
  expect(findDestinations("0163").map(d=>d.id)).toEqual(["tbilisi"]);
  expect(findDestinations("0400").map(d=>d.id)).toEqual(["ambrolauri"]);
  expect(findDestinations("9999")).toEqual([]);
  expect(zoneFor({}, "okami-akhalkalaki")).toBeNull();
  expect(zoneFor({}, "4900")).toBeNull();
  expect(zoneFor({}, "constructor")).toBeNull();
});

it("applies deliberate batch exceptions over a suggestion and restores only selected entries", () => {
  const next = editZones(plan.overrides, ["mtskheta","mestia"], "near");
  expect(zoneFor(next, "mestia")).toBe("near");
  expect(zoneFor(next, "mtskheta")).toBe("near");
  const reset = editZones(next, ["mestia"], null);
  expect(zoneFor(reset, "mestia")).toBe("difficult");
  expect(zoneFor(reset, "mtskheta")).toBe("near");
  expect(plan.overrides).toEqual({});
  expect(() => editZones(next, ["mtskheta","invalid"], "difficult")).toThrow();
});

it("quotes only the chosen settlement and preserves inclusive threshold and pickup rules", () => {
  for(const [id,price] of [["okami-kaspi",500],["kutaisi",1200],["mestia",2200],
    ["okami-akhalkalaki",null],["4900",null],["",null]] as const) {
    expect(previewCharge(plan,id,29999,30000)).toBe(price);
    expect(previewCharge(plan,id,30000,30000)).toBe(0);
    expect(previewCharge(plan,id,500,30000,true)).toBe(0);
  }
  expect(previewCharge({...plan, catalogVersion:"old"},"mestia",1000,30000)).toBeNull();
  expect(previewCharge({...plan, fees:{near:1500, standard:1500,difficult:1500}},"",12500,30000)).toBe(1500);
  expect(previewCharge(plan, "kutaisi",-1,30000)).toBeNull();
});

it("accepts decimal GEL with a comma or point without rounding invalid inputs", () => {
  expect(parseGel("0")).toBe(0);
  expect(parseGel("15,3")).toBe(1530);
  expect(parseGel("15.01")).toBe(1501);
  expect(parseGel("21474836.47")).toBe(2147483647);
  for (const value of ["", "-", "-1", "10.005", "10,0.1", "1e3", "21474836.48"]) expect(parseGel(value)).toBeNull();
});

it("imports only draft data onto the current revision and rejects unknown keys and obsolete catalogs",()=>{
  const sample={...plan,revision:52,overrides:{mestia:"standard" as const}};
  const text=exportZonePlan(sample);
  expect(importZonePlan(text,plan)).toEqual({...sample,revision:plan.revision});
  for(const patch of [{catalogVersion:"old"},{publish:true},{revision:10},{fees:{...plan.fees,near:-1}},
    {overrides:{"retired":"difficult"}},{overrides:{constructor:"standard"}},{overrides:{mestia:"whatever"}}])
    expect(()=>importZonePlan(JSON.stringify({...JSON.parse(text),...patch}),plan)).toThrow();
});
