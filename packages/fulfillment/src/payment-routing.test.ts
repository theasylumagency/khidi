import { expect, it } from "vitest";
import { users } from "@khidi/db";
import { createUuidV7 } from "@khidi/shared";
import { reservationFixture } from "../../reservations/src/reservation.test-fixture.ts";
import { readPaymentRouting, setPaymentRouting } from "./payment-routing.ts";

it("isolates each store's selections, replays saves and rejects stale or unauthorized changes", async () => {
  const f = await reservationFixture();
  const other = await reservationFixture();
  const staff = {type:"USER" as const, userId:f.actor.userId};
  const before = await readPaymentRouting(f.db, f.store.id);
  const input = {...before, store:f.store.id, card:"tbc", applePay:"off", googlePay:"bog", bogInstallment:false};
  const key = createUuidV7();
  const saved = await setPaymentRouting(f.db, staff, key, input);
  expect(await readPaymentRouting(f.db, f.store.id)).toEqual(saved.body);
  expect((await setPaymentRouting(f.db, staff, key, input)).body).toEqual(saved.body);
  await expect(setPaymentRouting(f.db, staff, createUuidV7(), input)).rejects.toMatchObject({code:"CONFLICT"});
  expect(await readPaymentRouting(f.db, other.store.id)).toEqual(before);
  const [manager] = await f.db.insert(users).values({id:createUuidV7(),role:"ORDER_MANAGER",fullName:"Routing fixture"}).returning();
  await expect(setPaymentRouting(f.db, {type:"USER",userId:manager!.id}, createUuidV7(), input)).rejects.toMatchObject({code:"FORBIDDEN"});
});
