import { randomBytes } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { legalEntities, storefrontApiKeys, storefrontPairings, storefronts, type DbExecutor } from "@khidi/db";
import { executeIdempotent, withDomainTransaction, type DomainTransactionContext } from "@khidi/domain";
import { acquireDomainLocks } from "@khidi/domain/locking";
import { createLegalEntity, createStorefront } from "@khidi/entities";
import { AppError, createUuidV7, sha256Hex } from "@khidi/shared";
import { claimSchema, pairingCommandSchema } from "./pairing-contract.ts";
import type { AuthenticatedPrincipal } from "./principal.ts";
import { assertRecentStrongAuth } from "./security-session.ts";

type Pairing = typeof storefrontPairings.$inferSelect;
const unavailableCode = () => new AppError("UNAUTHORIZED", "Invalid or expired invitation.");

function checkIdempotencyKey(key: string) {
  if (!z.string().uuid().safeParse(key).success) throw new AppError("VALIDATION_ERROR", "Invalid Idempotency-Key.");
}

async function record(ctx: DomainTransactionContext, id: string, state: string, storefrontId?: string) {
  const details = { state, ...(storefrontId ? { storefrontId } : {}) };
  await ctx.recordAudit({ action: "STOREFRONT_PAIRING_" + state, entityType: "storefront_pairing", entityId: id, after: details });
  await ctx.emitOutboxEvent({ eventType: "STOREFRONT_PAIRING_CHANGED", aggregateType: "storefront_pairing",
    aggregateId: id, payload: details, consumers: [] });
}

export async function listPendingPairings(db: DbExecutor, admin: AuthenticatedPrincipal) {
  if (admin.role !== "ADMIN") throw new AppError("FORBIDDEN", "Administrator required.");
  return db.select({ id: storefrontPairings.id, manifest: storefrontPairings.manifest,
    targetStorefrontId: storefrontPairings.targetStorefrontId, existingSeller: legalEntities.legalName,
    existingVat: legalEntities.pricesIncludeVat })
    .from(storefrontPairings)
    .leftJoin(legalEntities, sql`${legalEntities.taxId} = ${storefrontPairings.manifest}->'seller'->>'taxId'`)
    .where(eq(storefrontPairings.state, "PENDING")).orderBy(asc(storefrontPairings.createdAt));
}

async function approve(ctx: DomainTransactionContext, req: Pairing, userId: string, pricesIncludeVat?: boolean) {
  const { manifest: m, credentialHash, credentialPrefix } = req;
  if (!m || !credentialHash || !credentialPrefix) throw new AppError("CONFLICT", "Incomplete application.");
  await acquireDomainLocks(ctx.tx, { advisoryKeys: ["pairing:domain:" + m.domain, "pairing:seller:" + m.seller.taxId] });
  const [seller] = await ctx.tx.select().from(legalEntities).where(eq(legalEntities.taxId, m.seller.taxId)).for("update");
  const matches = await ctx.tx.select().from(storefronts)
    .where(sql`lower(rtrim(${storefronts.domain}, '.')) = ${m.domain}`).for("update");
  const existing = matches[0];
  if (matches.length > 1 || (existing?.id ?? null) !== req.targetStorefrontId ||
      (existing && (!existing.active || existing.sellerEntityId !== seller?.id)) || seller?.active === false) {
    throw new AppError("CONFLICT", "Store or seller differs from the invitation.", { blockedReason: "PAIRING_IDENTITY" });
  }
  const actor = { userId };
  if (!seller && pricesIncludeVat === undefined) {
    throw new AppError("VALIDATION_ERROR", "Confirm VAT treatment for the new seller.", { blockedReason: "PAIRING_VAT" });
  }
  const sellerId = seller?.id ?? (await createLegalEntity(ctx.tx, actor, {
    key: "E_" + randomBytes(10).toString("hex").toUpperCase(), legalName: m.seller.name, taxId: m.seller.taxId,
    pricesIncludeVat: pricesIncludeVat!
  })).id;
  const store = existing ?? await createStorefront(ctx.tx, actor, {
    key: "store-" + randomBytes(10).toString("hex"), name: m.name, domain: m.domain,
    sellerEntityId: sellerId, mediaBaseUrl: m.mediaBaseUrl
  });
  if (existing) {
    const prior = await ctx.tx.select({ id: storefrontApiKeys.id, createdAt: storefrontPairings.createdAt })
      .from(storefrontPairings).innerJoin(storefrontApiKeys, eq(storefrontPairings.apiKeyId, storefrontApiKeys.id))
      .where(eq(storefrontApiKeys.storefrontId, store.id));
    if (prior.some(row => row.createdAt >= req.createdAt)) {
      throw new AppError("CONFLICT", "A newer invitation was approved.", { blockedReason: "PAIRING_STALE" });
    }
    if (prior.length) {
      await ctx.tx.update(storefrontApiKeys).set({ active: false, revokedAt: new Date() })
        .where(and(inArray(storefrontApiKeys.id, prior.map(row => row.id)), eq(storefrontApiKeys.active, true)));
    }
  }
  const apiKeyId = createUuidV7();
  await ctx.tx.insert(storefrontApiKeys).values({ id: apiKeyId, storefrontId: store.id,
    name: "Pairing", keyPrefix: credentialPrefix, keyHash: credentialHash, createdBy: userId });
  await ctx.tx.update(storefrontPairings).set({ state: "APPROVED", apiKeyId, decidedBy: userId })
    .where(eq(storefrontPairings.id, req.id));
  await record(ctx, req.id, "APPROVED", store.id);
}

export async function managePairing(db: DbExecutor, admin: AuthenticatedPrincipal, key: string, raw: unknown) {
  if (admin.role !== "ADMIN") throw new AppError("FORBIDDEN", "Administrator required.");
  const parsed = pairingCommandSchema.safeParse(raw);
  if (!parsed.success) throw new AppError("VALIDATION_ERROR", "Invalid pairing command.");
  checkIdempotencyKey(key);
  const cmd = parsed.data;
  let code: string | undefined;
  const result = await db.transaction(async tx => {
    await assertRecentStrongAuth(tx, admin);
    return executeIdempotent<typeof cmd, { id: string; state: string; expiresAt?: string }>(tx,
      { scope: "pair-admin:" + admin.userId, idempotencyKey: key, payload: cmd },
      inner => withDomainTransaction(inner, { userId: admin.userId }, async ctx => {
        if (cmd.action === "INVITE") {
          if (cmd.targetStorefrontId) {
            const [target] = await ctx.tx.select({ active: storefronts.active }).from(storefronts)
              .where(eq(storefronts.id, cmd.targetStorefrontId));
            if (!target?.active) throw new AppError("NOT_FOUND", "Active storefront required.");
          }
          const id = createUuidV7();
          code = randomBytes(12).toString("hex").toUpperCase().match(/.{4}/g)!.join("-");
          const expiresAt = new Date(Date.now() + 30 * 60_000);
          await ctx.tx.insert(storefrontPairings).values({ id, codeHash: sha256Hex(code), invitedBy: admin.userId,
            targetStorefrontId: cmd.targetStorefrontId, expiresAt });
          await record(ctx, id, "INVITED", cmd.targetStorefrontId);
          return { status: 201, body: { id, state: "INVITED", expiresAt: expiresAt.toISOString() } };
        }
        const [req] = await ctx.tx.select().from(storefrontPairings).where(eq(storefrontPairings.id, cmd.id)).for("update");
        if (req?.state !== "PENDING") throw new AppError("CONFLICT", "Application is not pending.");
        if (cmd.action === "APPROVE") {
          await approve(ctx, req, admin.userId, cmd.pricesIncludeVat);
        } else {
          await ctx.tx.update(storefrontPairings).set({ state: "REJECTED", decidedBy: admin.userId }).where(eq(storefrontPairings.id, req.id));
          await record(ctx, req.id, "REJECTED");
        }
        return { status: 200, body: { id: req.id, state: cmd.action === "APPROVE" ? "APPROVED" : "REJECTED" } };
      }));
  });
  return { status: result.status, body: { ...result.body, ...(code ? { code } : {}) } };
}

export function readPairingBearer(header: string | null) {
  const value = /^Bearer (sf_[0-9a-f]{12}_[0-9a-f]{48})$/.exec(header ?? "")?.[1];
  if (!value) throw new AppError("UNAUTHORIZED", "Store credential required.");
  return { hash: sha256Hex(value), prefix: value.slice(0, 15) };
}

export async function claimPairing(db: DbExecutor, credential: ReturnType<typeof readPairingBearer>, key: string, raw: unknown) {
  checkIdempotencyKey(key);
  const input = claimSchema.safeParse(raw);
  if (!input.success) throw new AppError("VALIDATION_ERROR", "Invalid application.");
  const { code, manifest } = input.data;
  const [invite] = await db.select({ id: storefrontPairings.id }).from(storefrontPairings)
    .where(eq(storefrontPairings.codeHash, sha256Hex(code)));
  if (!invite) throw unavailableCode();
  return executeIdempotent(db, { scope: "pair-claim:" + invite.id, idempotencyKey: key, payload: { manifest, credential: credential.hash } },
    tx => withDomainTransaction(tx, { principalType: "SYSTEM_WORKFLOW", principalId: invite.id }, async ctx => {
      const [accepted] = await ctx.tx.update(storefrontPairings).set({ manifest, state: "PENDING",
        credentialHash: credential.hash, credentialPrefix: credential.prefix })
        .where(and(eq(storefrontPairings.id, invite.id), eq(storefrontPairings.state, "INVITED"),
          sql`${storefrontPairings.expiresAt} > clock_timestamp()`)).returning({ id: storefrontPairings.id });
      if (!accepted) throw unavailableCode();
      await record(ctx, accepted.id, "PENDING");
      return { status: 202, body: { state: "PENDING" } };
    }));
}

export async function pairingStatus(db: DbExecutor, credential: ReturnType<typeof readPairingBearer>) {
  const [row] = await db.select({ state: storefrontPairings.state, store: storefronts.key, activeStore: storefronts.active,
    activeKey: storefrontApiKeys.active, revokedAt: storefrontApiKeys.revokedAt, expiresAt: storefrontApiKeys.expiresAt })
    .from(storefrontPairings).leftJoin(storefrontApiKeys, eq(storefrontApiKeys.id, storefrontPairings.apiKeyId))
    .leftJoin(storefronts, eq(storefronts.id, storefrontApiKeys.storefrontId))
    .where(eq(storefrontPairings.credentialHash, credential.hash));
  if (!row) throw new AppError("UNAUTHORIZED", "Unknown credential.");
  if (row.state !== "APPROVED") return { state: row.state };
  if (!row.activeStore || !row.activeKey || row.revokedAt || (row.expiresAt && row.expiresAt <= new Date())) {
    return { state: "DISCONNECTED" };
  }
  return { state: "APPROVED", store: row.store };
}
