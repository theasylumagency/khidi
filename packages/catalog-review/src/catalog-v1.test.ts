import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { catalogPilotBaseline, connectMigratorDatabase, type AppDatabase } from "@khidi/db";
import { createSkuDraft } from "@khidi/products";
import { readCatalogEditorial } from "@khidi/products/catalog-v1";
import { syncCatalogSubmission } from "@khidi/products/catalog-v1-sync";
import { createUuidV7 as uuid } from "@khidi/shared";
import type { AuthenticatedPrincipal } from "@khidi/auth";
import { listPilot, savePilot } from "./pilot.ts";
import { fieldKeys, startReview } from "./fields.ts";

it("syncs only submitted, confirmed fields to the mapped SKU and preserves canonical approval on replay", async () => {
  const connection = connectMigratorDatabase(),
    rollback = new Error("rollback catalog fixture");
  try {
    await expect(
      connection.db.transaction(async (tx) => {
        const [wp, batch, review, source, actor] = [7171, uuid(), uuid(), uuid(), uuid()] as const;
        const reviewer: AuthenticatedPrincipal = {
          userId: actor,
          role: "CATALOG_REVIEWER",
          email: null,
          fullName: "Reviewer",
          locale: "ka",
          entityIds: [],
          permissions: [],
          authMethod: "OFFICE_PASSWORD_TOTP",
          deviceId: null
        };
        await tx.execute(
          sql`INSERT INTO users(id,full_name,email,role) VALUES (${actor},'Reviewer',${actor + "@example.test"},'CATALOG_REVIEWER')`
        );
        const sku = await createSkuDraft(tx, { userId: actor }, {});
        await tx.execute(sql`INSERT INTO catalog_review_batches(id,source_sha256,sources,created_at)
      VALUES(${batch},${batch.replaceAll("-", "").repeat(2)},${JSON.stringify({ baseline: catalogPilotBaseline })}::jsonb,'1995-01-01')`);
        await tx.execute(sql`INSERT INTO catalog_review_assignments VALUES (${batch},${actor})`);
        await tx.execute(sql`INSERT INTO catalog_legacy_products(id,batch_id,wordpress_id,source_status,baseline,review_source,recommended_order)
      VALUES (${review},${batch},${wp},'PUBLISHED','{}','{}',1)`);
        await tx.execute(
          sql`INSERT INTO catalog_v1_source(id,digest,batch_id,metadata) VALUES (${source},${"a".repeat(64)},${batch},'{}')`
        );
        await tx.execute(
          sql`INSERT INTO catalog_v1_items VALUES ('at-7171',7171,${sku.id},${source},'{"id":"at-7171"}')`
        );
        await tx.execute(sql`SET LOCAL ROLE hub_app`);
        const db = tx as unknown as AppDatabase;
        const row = (await listPilot(tx, reviewer, review))[0]!;
        const fields = startReview(row.original);
        for (const key of fieldKeys) fields[key].verdict = "OK";
        fields.name = { value: ["დადასტურებული სახელი"], verdict: "EDIT", unknown: false, reason: "" };
        fields.description.unknown = true;
        fields.links = { value: [], verdict: "UNNEEDED", unknown: false, reason: "" };
        const response = {
          fields,
          answers: row.card.questions.map(() => ({ state: "UNKNOWN" as const, text: "", source: "" })),
          assortment: "ACTIVE" as const
        };
        await savePilot(db, reviewer, uuid(), { productId: review, revision: 0, submit: false, response });
        expect(await readCatalogEditorial(tx, sku.id)).toMatchObject({
          editorial_state: "IN_REVIEW",
          approved_fields: {}
        });
        const key = uuid(),
          request = { productId: review, revision: 1, submit: true, response };
        const closed = await savePilot(db, reviewer, key, request);
        expect((await savePilot(db, reviewer, key, request)).body).toEqual(closed.body);
        await syncCatalogSubmission(tx, closed.body.id);
        const item = await readCatalogEditorial(tx, sku.id);
        expect(item).toMatchObject({
          editorial_state: "NEEDS_UPDATE",
          approved_fields: { name: fields.name.value, links: [] },
          revision: 2
        });
        expect(item?.approved_fields.description).toBeUndefined();
        expect(
          (
            await tx.execute(sql`SELECT v.display_name,v.full_description FROM sku_content_versions v
      JOIN catalog_v1_text_transfers t ON t.version_id=v.id WHERE t.entry_id=${closed.body.id}`)
          ).rows
        ).toEqual([{ display_name: fields.name.value[0], full_description: "" }]);
        expect(
          (await tx.execute(sql`SELECT * FROM sku_content_approvals WHERE sku_id=${sku.id}`)).rows
        ).toHaveLength(0);
        // ADR-022: a later round's submission becomes the editorial authority; the earlier one stays as history.
        const later = { ...response, fields: { ...fields, name: { ...fields.name, value: ["მეორედ გადახედილი სახელი"] } } };
        await tx.execute(sql`INSERT INTO catalog_feedback_entries(id,product_id,actor_id,revision,round_no,submitted,response,card)
          VALUES (${uuid()},${review},${actor},3,2,true,${JSON.stringify(later)}::jsonb,'{}')`);
        expect(await readCatalogEditorial(tx, sku.id)).toMatchObject({
          revision: 3, approved_fields: { name: ["მეორედ გადახედილი სახელი"] }
        });
        throw rollback;
      })
    ).rejects.toBe(rollback);
  } finally {
    await connection.close();
  }
});
