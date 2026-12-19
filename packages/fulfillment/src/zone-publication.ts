import { sql } from "drizzle-orm";
import { z } from "zod";
import type { DbExecutor } from "@khidi/db";
import { parseInput } from "@khidi/reservations";
import { workflowCommand } from "@khidi/reservations/internal";
import { AppError, createUuidV7, enabledShowcaseStore } from "@khidi/shared";
import { assertFulfillmentOfficeAccess } from "./office.ts";
import { latestDraft } from "./zone-drafts.ts";
import { catalogVersion, destinations, zoneFor, type ZoneDraft } from "./zone-plan.ts";

type Staff = {type:"USER";userId:string};
const minor=z.number().int().min(0).max(2147483647);
const revision=z.number().int().positive().max(2147483647);
const fees=z.object({near:minor,standard:minor,difficult:minor}).strict();
const policy=z.object({
  revision,thresholdMinor:minor,feeMinor:minor,
  zonal:z.object({catalogVersion:z.string().min(1),fees,draftRevision:revision}).nullable()
});
const publish=z.object({
  revision, draftRevision:revision, catalogVersion:z.string().max(128),
  thresholdMinor:minor, coverageConfirmed:z.literal(true), checkoutsTested:z.literal(true)
}).strict();

async function admin(db:DbExecutor,staff:Staff) {
  if ((await assertFulfillmentOfficeAccess(db,staff)).role!=="ADMIN")
    throw new AppError("FORBIDDEN","Administrator required.");
}

// Single statement to avoid mixing a previous fee with a newer map during publication.
export async function activePolicy(db:DbExecutor) {
  const rows=await db.execute(sql`
    select t.revision,t.fee_minor as "feeMinor",t.threshold_minor as "thresholdMinor",
      case when p.tariff_revision is not null then jsonb_build_object(
        'draftRevision',p.draft_revision,'catalogVersion',p.catalog_version,
        'fees',jsonb_build_object('near',d.near_minor,'standard',d.standard_minor,'difficult',d.difficult_minor))
      end as zonal
    from delivery_tariffs t left join delivery_zone_publications p on p.tariff_revision=t.revision
    left join delivery_zone_drafts d on d.revision=p.draft_revision
    order by t.revision desc limit 1`);
  return policy.parse(rows.rows[0]);
}
export async function storefrontTariff(db:DbExecutor) {
  const {revision,thresholdMinor,feeMinor,zonal}=await activePolicy(db);
  // The legacy parser requires feeMinor. Omit it so old clients cannot use a guessed fee.
  return zonal ? {revision,thresholdMinor,zonal:{catalogVersion:zonal.catalogVersion,fees:zonal.fees}}
    : {revision,thresholdMinor,feeMinor};
}
export async function storefrontDestinations(db:DbExecutor,raw:string|null) {
  const value=parseInput(z.string().max(10).regex(/^[1-9]\d*$/).transform(Number).pipe(revision),raw);
  const result=await db.execute(sql`
    select directory from delivery_zone_publications
    where tariff_revision=${value} and tariff_revision=(select max(revision) from delivery_tariffs)`);
  const directory=result.rows[0]?.directory;
  if(!directory || typeof directory!=="object") throw new AppError("CONFLICT","Stale tariff.");
  return {revision:value,destinations:Object.values(directory)};
}

export function publicationDirectory(draft:ZoneDraft) {
  if(draft.catalogVersion!==catalogVersion) throw new AppError("CONFLICT","Recheck catalog changes.");
  const seen=new Set<string>();
  const result=Object.fromEntries(destinations.map(({id,name,area,region,kind,unit,lookupCodes})=>{
    const zone=zoneFor(draft.overrides,id);
    const identity=JSON.stringify([name,area,region,kind,unit]);
    if(!zone || !area || !kind || !name || !region || seen.has(identity))
      throw new AppError("PRECONDITION_FAILED","Resolve all settlements first.");
    seen.add(identity);
    return [id,{id,name,area,region,kind,unit,zone,codes:lookupCodes}] as const;
  }));
  if(!destinations.length || Object.keys(result).length!==destinations.length)
    throw new AppError("PRECONDITION_FAILED","Invalid destination list.");
  return result;
}

async function connectedStores(db:DbExecutor) {
  const rows=await db.execute(sql`select distinct s.key from storefronts s
    join storefront_api_keys k on k.storefront_id=s.id
    where s.active and k.active and k.revoked_at is null and (k.expires_at is null or k.expires_at>now())`);
  return rows.rows.filter(r=>enabledShowcaseStore(String(r.key))).length;
}
export async function publicationStatus(db:DbExecutor,staff:Staff) {
  await admin(db,staff);
  const [current,connected,history]=await Promise.all([activePolicy(db),connectedStores(db),
    db.execute(sql`select t.revision,t.threshold_minor as "thresholdMinor", t.fee_minor as "feeMinor",
        p.draft_revision as "draftRevision", t.created_at as published,
        d.near_minor as near,d.standard_minor as standard,d.difficult_minor as difficult
      from delivery_tariffs t left join delivery_zone_publications p on p.tariff_revision=t.revision
      left join delivery_zone_drafts d on d.revision=p.draft_revision order by t.revision desc limit 10`)]);
  return {current,connected,history:history.rows.map(row=>({
    revision:Number(row.revision), thresholdMinor:Number(row.thresholdMinor),
    published:new Date(String(row.published)).toISOString(), feeMinor:Number(row.feeMinor),
    fees:row.draftRevision?fees.parse({near:row.near,standard:row.standard,difficult:row.difficult}):null
  }))};
}
export type PublicationStatus = Awaited<ReturnType<typeof publicationStatus>>;

export async function publishZones(db:DbExecutor,staff:Staff,key:string,raw:unknown) {
  await admin(db,staff);
  const input=parseInput(publish,raw);
  return workflowCommand(db,staff,"publish-delivery-zones",key,input,async ctx=>{
    await admin(ctx.tx,staff);
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext('delivery-zone-draft'))`);
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext('delivery-tariff'))`);
    const before=await activePolicy(ctx.tx);
    const draft=await latestDraft(ctx.tx);
    if(before.revision!==input.revision || draft.revision!==input.draftRevision || input.catalogVersion!==catalogVersion)
      throw new AppError("CONFLICT","Recheck tariff or draft.");
    const directory=publicationDirectory(draft);
    if(await connectedStores(ctx.tx)<2) throw new AppError("PRECONDITION_FAILED","Both stores must be connected.");
    const id=createUuidV7(),next=before.revision+1;
    // Retain the last flat amount solely as the proposed value for an explicit rollback.
    await ctx.tx.execute(sql`insert into delivery_tariffs(id,revision,threshold_minor,fee_minor)
      values(${id},${next},${input.thresholdMinor},${before.feeMinor})`);
    await ctx.tx.execute(sql`insert into delivery_zone_publications(tariff_revision,draft_revision,catalog_version,directory)
      values(${next},${draft.revision},${catalogVersion},${JSON.stringify(directory)}::jsonb)`);
    const after={revision:next,thresholdMinor:input.thresholdMinor,draftRevision:draft.revision,
      fees:draft.fees,catalogVersion,count:Object.keys(directory).length};
    await ctx.recordAudit({action:"DELIVERY_TARIFF_CHANGED",entityType:"delivery_tariff",entityId:id,before,
      after:{...after,coverageConfirmed:input.coverageConfirmed,checkoutsTested:input.checkoutsTested}});
    await ctx.emitOutboxEvent({eventType:"DELIVERY_TARIFF_CHANGED",aggregateType:"delivery_tariff",
      aggregateId:id,payload:after,consumers:[]});
    return {status:200,body:after};
  });
}
