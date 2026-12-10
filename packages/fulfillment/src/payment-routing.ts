import { sql } from "drizzle-orm";
import { z } from "zod";
import type { DbExecutor } from "@khidi/db";
import { AppError } from "@khidi/shared";
import { parseInput } from "@khidi/reservations";
import { workflowCommand } from "@khidi/reservations/internal";
import { assertFulfillmentOfficeAccess } from "./office.ts";

const routing = z.object({
  revision: z.number().int().nonnegative(),
  card: z.enum(["auto", "bog", "tbc", "off"]),
  applePay: z.enum(["bog", "tbc", "off"]),
  googlePay: z.enum(["bog", "tbc", "off"]),
  bogInstallment: z.boolean(),
  tbcInstallment: z.boolean(),
}).strict();
export type PaymentRouting = z.infer<typeof routing>;
const initial: PaymentRouting = { revision: 0, card: "auto", applePay: "bog", googlePay: "bog", bogInstallment: true, tbcInstallment: true };

export async function readPaymentRouting(db: DbExecutor, store: string): Promise<PaymentRouting> {
  const rows = await db.execute(sql`select revision, card, apple_pay as "applePay", google_pay as "googlePay",
    bog_installment as "bogInstallment", tbc_installment as "tbcInstallment"
    from storefront_payment_routing where storefront_id = ${store} order by revision desc limit 1`);
  return rows.rows[0] ? routing.parse(rows.rows[0]) : initial;
}

export async function setPaymentRouting(db: DbExecutor, staff: {type:"USER"; userId:string}, key: string, raw: unknown) {
  const input = parseInput(routing.extend({store: z.string().uuid()}).strict(), raw);
  const {store, ...settings} = input;
  return workflowCommand(db, staff, "store-payment-routing", key, input, async ctx => {
    if ((await assertFulfillmentOfficeAccess(ctx.tx, staff)).role !== "ADMIN") throw new AppError("FORBIDDEN", "Administrator required.");
    const locked = await ctx.tx.execute(sql`select id from storefronts where id = ${store} and active for update`);
    if (!locked.rowCount) throw new AppError("NOT_FOUND", "Store unavailable.");
    const before = await readPaymentRouting(ctx.tx, store);
    if (before.revision !== settings.revision) throw new AppError("CONFLICT", "Payment routing has changed.");
    const after = {...settings, revision: before.revision + 1};
    await ctx.tx.execute(sql`insert into storefront_payment_routing
      (storefront_id, revision, card, apple_pay, google_pay, bog_installment, tbc_installment)
      values (${store}, ${after.revision}, ${after.card}, ${after.applePay}, ${after.googlePay}, ${after.bogInstallment}, ${after.tbcInstallment})`);
    await ctx.recordAudit({action:"STOREFRONT_PAYMENT_ROUTING_CHANGED", entityType:"storefront", entityId:store, before, after});
    await ctx.emitOutboxEvent({eventType:"STOREFRONT_PAYMENT_ROUTING_CHANGED", aggregateType:"storefront", aggregateId:store, payload:after, consumers:[]});
    return {status:200, body:after};
  });
}
