import { expect, it, vi } from "vitest";
import { getDb, users } from "@khidi/db";
import { loadPrincipalByUserId, webauthnConfig, type AuthenticatedPrincipal } from "@khidi/auth";
import { createUuidV7 } from "@khidi/shared";
import { readZoneDraft } from "@khidi/fulfillment/zone-drafts";
import { readDeliveryTariff } from "@khidi/fulfillment/delivery-tariff";
import { POST } from "./route.ts";

const session = vi.hoisted(() => ({ principal: null as AuthenticatedPrincipal | null }));
vi.mock("../../../lib/session.ts", () => ({getCurrentPrincipal: async () => session.principal}));

it("protects draft access at the fulfillment endpoint and keeps publication separate", async () => {
  const db = getDb(), origin = webauthnConfig().origin;
  const admin = (await db.query.users.findFirst({where:(u,{and,eq}) => and(eq(u.role,"ADMIN"),eq(u.active,true))}))!;
  const principal = await loadPrincipalByUserId(db, admin.id);
  const staff = {type:"USER" as const, userId:admin.id};
  const original = await readZoneDraft(db,staff);
  const live = await readDeliveryTariff(db);
  const key = createUuidV7();
  const input = {...original, overrides:{"okami-kaspi":"standard"}};
  const request = (source = origin, body:unknown = input) => POST(new Request(origin + "/api/fulfillment", {
    method:"POST", headers:{"Content-Type":"application/json", "Origin":source, "Idempotency-Key":key},
    body:JSON.stringify({action:"zone-draft", input:body})
  }));
  expect((await request()).status).toBe(401);
  const [manager] = await db.insert(users).values({id:createUuidV7(),role:"ORDER_MANAGER",fullName:"Zone route fixture"}).returning();
  session.principal = {...principal, userId:manager!.id, role:"ORDER_MANAGER", permissions:[]};
  expect((await request()).status).toBe(403);
  session.principal = principal;
  expect((await request("https://wrong.invalid")).status).toBe(403);
  expect((await request(origin, {...input,publish:true})).status).toBe(400);
  expect((await request(origin, {...input,notes:"x".repeat(16385)})).status).toBe(413);
  const saved = await request();
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({...input,revision:original.revision+1});
  expect(await (await request()).json()).toEqual(await readZoneDraft(db,staff));
  expect(await readDeliveryTariff(db)).toEqual(live);
});
