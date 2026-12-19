import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { storefrontApiKeys,users } from "@khidi/db";
import { createUuidV7 } from "@khidi/shared";
import { reservationFixture } from "../../reservations/src/reservation.test-fixture.ts";
import { readDeliveryTariff, setDeliveryTariff } from "./delivery-tariff.ts";
import { readZoneDraft, saveZoneDraft } from "./zone-drafts.ts";
import { catalogVersion, destinations, packOverrides, suggestedZone, unpackOverrides, type Zone } from "./zone-plan.ts";
import { publicationStatus, publishZones, storefrontDestinations, storefrontTariff } from "./zone-publication.ts";

it("round trips every assignment as a single bounded payload with exact catalog length",()=>{
  const all=Object.fromEntries(destinations.map(d=>[d.id,"standard" as const]));
  const data=packOverrides(all);
  expect(data).toHaveLength(3733);
  expect(unpackOverrides(data)).toEqual(all);
  expect(()=>unpackOverrides(data.slice(1))).toThrow();
  expect(()=>unpackOverrides("9"+data.slice(1))).toThrow();
});

it("holds pricing until both shops, review and the exact versions are confirmed, then freezes and rolls back",async()=>{
  const f=await reservationFixture();
  const staff={type:"USER" as const,userId:f.actor.userId};
  const db=f.db;
  const original=await readDeliveryTariff(db);
  const draft=await readZoneDraft(db,staff);
  const [manager]=await db.insert(users).values({id:createUuidV7(),role:"ORDER_MANAGER",fullName:"Review fixture"}).returning();
  const limited={type:"USER" as const,userId:manager!.id};
  const amounts={near:0,standard:1090,difficult:2490};
  const plan={...draft,fees:amounts,overrides:{}};
  const input={revision:original.revision,draftRevision:plan.revision+1,
    catalogVersion,thresholdMinor:30000,coverageConfirmed:true,checkoutsTested:true};
  try {
    vi.stubEnv("KHIDI_SHOWCASE_STOREFRONT_KEY",f.store.key);
    vi.stubEnv("KHIDI_ADDITIONAL_ORDER_STOREFRONTS","");
    await saveZoneDraft(db,staff,createUuidV7(),plan);
    await expect(publishZones(db,limited,createUuidV7(),input)).rejects.toMatchObject({code:"FORBIDDEN"});
    await expect(publishZones(db,staff,createUuidV7(),input)).rejects.toThrow(/Resolve/);
    const overrides:Record<string,Zone>=Object.fromEntries(destinations.filter(d=>!suggestedZone(d)).map(d=>[d.id,"standard" as const]));
    overrides["okami-akhalkalaki"]="difficult";
    const updated=await saveZoneDraft(db,staff,createUuidV7(),{...plan,revision:input.draftRevision,overrides:packOverrides(overrides)});
    const ready={...input,draftRevision:updated.body.revision};
    expect(updated.body.overrides).toEqual(overrides);
    await expect(publishZones(db,staff,createUuidV7(),input)).rejects.toMatchObject({code:"CONFLICT"});
    await expect(publishZones(db,staff,createUuidV7(),ready)).rejects.toThrow(/Both/);
    vi.stubEnv("KHIDI_ADDITIONAL_ORDER_STOREFRONTS",f.stores[1]!.key);
    await db.insert(storefrontApiKeys).values({id:createUuidV7(),storefrontId:f.stores[1]!.id,name:"Zones fixture",keyPrefix:"zy",keyHash:createUuidV7()});
    for (const patch of [{coverageConfirmed:false},{checkoutsTested:false},{fees:amounts},{thresholdMinor:-1}])
      await expect(publishZones(db,staff,createUuidV7(),{...ready,...patch})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
    expect(await storefrontTariff(db)).toEqual(original);
    const key=createUuidV7();
    const saved=await publishZones(db,staff,key,ready);
    const revision=saved.body.revision;
    expect(revision).toBe(original.revision+1);
    expect((await publishZones(db,staff,key,ready)).body).toEqual(saved.body);
    await expect(publishZones(db,staff,createUuidV7(),ready)).rejects.toMatchObject({code:"CONFLICT"});
    expect(await storefrontTariff(db)).toEqual({revision,thresholdMinor:30000,zonal:{catalogVersion,fees:amounts}});
    const directory=await storefrontDestinations(db,String(revision));
    expect(directory.destinations).toHaveLength(destinations.length);
    expect(directory.destinations).toContainEqual({id:"okami-kaspi",name:"ოკამი",area:"კასპი",kind:"სოფელი",region:"შიდა ქართლი",zone:"near",codes:["2600"]});
    expect(directory.destinations).toContainEqual(expect.objectContaining({id:"okami-akhalkalaki",zone:"difficult",codes:["0700"]}));
    expect(JSON.stringify(directory)).not.toMatch(/reason|warehouse|route|override|check"|highlandHint/);
    await expect(storefrontDestinations(db,"2x")).rejects.toMatchObject({code:"VALIDATION_ERROR"});
    await saveZoneDraft(db,staff,createUuidV7(),{...updated.body,fees:{...amounts,near:4100},overrides:{}});
    expect((await storefrontTariff(db)).zonal?.fees).toEqual(amounts);
    expect((await publicationStatus(db,staff)).history[0]?.fees).toEqual(amounts);
    await expect(setDeliveryTariff(db,staff,createUuidV7(),{...original,revision})).rejects.toMatchObject({code:"PRECONDITION_FAILED"});
    await setDeliveryTariff(db,staff,createUuidV7(),{...original,revision,replaceZones:true});
    await expect(storefrontDestinations(db,String(revision))).rejects.toMatchObject({code:"CONFLICT"});
    expect(await storefrontTariff(db)).toEqual({...original,revision:revision+1});
    expect((await db.execute(sql`select 1 from delivery_zone_publications where tariff_revision=${revision}`)).rowCount).toBe(1);
  } finally {
    vi.unstubAllEnvs();
    const current=await readDeliveryTariff(db);
    if(current.revision===original.revision+1) await setDeliveryTariff(db,staff,createUuidV7(),{...original,revision:current.revision,replaceZones:true});
    await saveZoneDraft(db,staff,createUuidV7(),{...draft,revision:(await readZoneDraft(db,staff)).revision});
  }
});
