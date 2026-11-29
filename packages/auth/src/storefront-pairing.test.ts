import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { getDb, idempotencyKeys, legalEntities, storefrontApiKeys, storefrontPairings, storefronts } from "@khidi/db";
import { createUuidV7, sha256Hex } from "@khidi/shared";
import { serviceAdminFixture } from "./storefront-service.test-fixture.ts";
import { claimPairing, managePairing, pairingStatus, readPairingBearer } from "./storefront-pairing.ts";
import { verifyStorefrontServiceCredential } from "./storefront-service.ts";

function applicant() {
  const raw = "sf_" + randomBytes(6).toString("hex") + "_" + randomBytes(24).toString("hex");
  return { raw, credential: readPairingBearer("Bearer " + raw) };
}
function manifest() {
  const token = createUuidV7();
  return { version: 1, name: "Store fixture", domain: token + ".example", mediaBaseUrl: "https://media.example/files",
    seller: { name: "Seller fixture", taxId: token.slice(-12) } };
}

it("pairs a new store, reuses a seller, and replaces only the reconnecting store's pairing credential", async () => {
  const db = getDb(), admin = await serviceAdminFixture(db), data = manifest(), first = applicant();
  const key = createUuidV7();
  const invite = await managePairing(db, admin, key, { action: "INVITE" });
  const code = invite.body.code!;
  expect((await managePairing(db, admin, key, { action: "INVITE" })).body).not.toHaveProperty("code");
  expect(JSON.stringify(await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.idempotencyKey, key)))).not.toContain(code);
  const submit = { code, manifest: data }, claimKey = createUuidV7();
  const claims = await Promise.all([claimPairing(db, first.credential, claimKey, submit), claimPairing(db, first.credential, claimKey, submit)]);
  expect(claims.map(c => c.replayed).sort()).toEqual([false, true]);
  expect(await pairingStatus(db, first.credential)).toEqual({ state: "PENDING" });
  expect(await db.select().from(legalEntities).where(eq(legalEntities.taxId, data.seller.taxId))).toHaveLength(0);
  expect(await db.select().from(storefrontApiKeys).where(eq(storefrontApiKeys.keyHash, first.credential.hash))).toHaveLength(0);
  await expect(claimPairing(db, applicant().credential, createUuidV7(), submit)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  const approve = { action: "APPROVE", id: invite.body.id, pricesIncludeVat: true };
  const decisionKey = createUuidV7();
  await managePairing(db, admin, decisionKey, approve);
  await managePairing(db, admin, decisionKey, approve);
  const [store] = await db.select().from(storefronts).where(eq(storefronts.domain, data.domain));
  expect(await pairingStatus(db, first.credential)).toEqual({ state: "APPROVED", store: store!.key });
  const verify = (rawApiKey: string) => verifyStorefrontServiceCredential(db, { requestedStorefrontKey: store!.key, rawApiKey });
  expect((await verify(first.raw)).storefrontId).toBe(store!.id);
  const other = applicant(), duplicate = await managePairing(db, admin, createUuidV7(), { action: "INVITE" });
  await claimPairing(db, other.credential, createUuidV7(), { code: duplicate.body.code, manifest: data });
  await expect(managePairing(db, admin, createUuidV7(), { action: "APPROVE", id: duplicate.body.id }))
    .rejects.toMatchObject({ code: "CONFLICT" });
  await managePairing(db, admin, createUuidV7(), { action: "REJECT", id: duplicate.body.id });
  expect(await pairingStatus(db, other.credential)).toEqual({ state: "REJECTED" });
  const newStore = await managePairing(db, admin, createUuidV7(), { action: "INVITE" });
  const secondStore = applicant();
  await claimPairing(db, secondStore.credential, createUuidV7(), { code: newStore.body.code,
    manifest: { ...data, domain: "second." + data.domain, seller: { ...data.seller, name: "Changed proposed name" } } });
  await managePairing(db, admin, createUuidV7(), { action: "APPROVE", id: newStore.body.id });
  const sellers = await db.select().from(legalEntities).where(eq(legalEntities.taxId, data.seller.taxId));
  expect(sellers.map(s => s.legalName)).toEqual([data.seller.name]);
  const replacement = applicant();
  const reconnect = await managePairing(db, admin, createUuidV7(), { action: "INVITE", targetStorefrontId: store!.id });
  await claimPairing(db, replacement.credential, createUuidV7(), { code: reconnect.body.code, manifest: data });
  await managePairing(db, admin, createUuidV7(), { action: "APPROVE", id: reconnect.body.id });
  expect((await verify(replacement.raw)).storefrontId).toBe(store!.id);
  await expect(verify(first.raw)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(await pairingStatus(db, first.credential)).toEqual({ state: "DISCONNECTED" });
  expect((await pairingStatus(db, secondStore.credential)).state).toBe("APPROVED");
  expect(await db.select().from(storefronts).where(eq(storefronts.domain, data.domain))).toHaveLength(1);
});

it("rejects expired invitations, unprivileged decisions, malformed manifests and unknown status credentials", async () => {
  const db = getDb(), admin = await serviceAdminFixture(db), first = applicant();
  await expect(managePairing(db, { ...admin, role: "OPERATOR" }, createUuidV7(), { action: "INVITE" }))
    .rejects.toMatchObject({ code: "FORBIDDEN" });
  const req = await managePairing(db, admin, createUuidV7(), { action: "INVITE" });
  const input = { code: req.body.code, manifest: manifest() };
  await expect(claimPairing(db, first.credential, createUuidV7(), { ...input, manifest: { ...input.manifest, customer: {} } }))
    .rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  await db.update(storefrontPairings).set({ createdAt: new Date(Date.now()-7200000), expiresAt: new Date(Date.now()-3600000) })
    .where(eq(storefrontPairings.codeHash, sha256Hex(req.body.code!)));
  await expect(claimPairing(db, first.credential, createUuidV7(), input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await expect(pairingStatus(db, first.credential)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
});
