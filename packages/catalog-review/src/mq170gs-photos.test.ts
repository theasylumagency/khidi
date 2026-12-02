import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { catalogLegacyProducts, catalogReviewBatches, catalogReviewPhotoLinks, catalogReviewPhotos, connectMigratorDatabase } from "@khidi/db";
import { createUuidV7 as uuid } from "@khidi/shared";

const migration = readFileSync(new URL("../../db/migrations/0074_catalog_review_mq170gs_photos.sql", import.meta.url), "utf8");

it("links the reviewer's 7393 uploads to the 7171 card once, after its own photos", async () => {
  const migrator = connectMigratorDatabase(), rollback = new Error("rollback mq170gs fixture");
  try {
    await expect(migrator.db.transaction(async tx => {
      const batch = uuid(), real = uuid(), wrong = uuid(), imported = uuid(), upload = uuid(), other = uuid();
      await tx.insert(catalogReviewBatches).values({ id: batch, sources: {}, sourceSha256: batch.replaceAll("-", "").repeat(2) });
      await tx.insert(catalogLegacyProducts).values([real, wrong].map((id, i) => ({ id, batchId: batch, wordpressId: i ? 7171 : 7393,
        sourceStatus: "PUBLISHED" as const, baseline: {}, reviewSource: {} })));
      await tx.insert(catalogReviewPhotos).values([imported, upload, other].map((id, i) => ({ id, batchId: batch, assetKey: "k" + id,
        sourceUrl: i === 1 ? "review:" + id : "https://example.test/" + id, audit: {}, rawKey: "raw/" + id, rawSha256: "a".repeat(64),
        previewKey: "master/" + id, previewSha256: "a".repeat(64) })));
      await tx.insert(catalogReviewPhotoLinks).values([
        { batchId: batch, productId: wrong, photoId: imported, position: 1 },
        { batchId: batch, productId: real, photoId: other, position: 1 },
        { batchId: batch, productId: real, photoId: upload, position: 2 }]);
      const links = async () => (await tx.execute<{ photo_id: string; position: number }>(sql`SELECT photo_id, position
        FROM catalog_review_photo_links WHERE product_id = ${wrong} ORDER BY position`)).rows;
      await tx.execute(sql.raw(migration));
      await tx.execute(sql.raw(migration));
      expect(await links()).toEqual([{ photo_id: imported, position: 1 }, { photo_id: upload, position: 2 }]);
      throw rollback;
    })).rejects.toBe(rollback);
  } finally { await migrator.close(); }
});
