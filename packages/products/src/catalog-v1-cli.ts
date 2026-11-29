import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { connectMigratorDatabase } from "@khidi/db";
import { readCatalogV1, reconcileCatalogV1 } from "./catalog-v1-import.ts";

const {
  positionals: [file, ...extra],
  values
} = parseArgs({
  allowPositionals: true,
  options: {
    batch: { type: "string" },
    mapping: { type: "string" },
    apply: { type: "boolean" },
    admin: { type: "string" },
    "expect-database": { type: "string" }
  }
});
if (
  !file ||
  extra.length ||
  (values.apply
    ? !values.admin || !values["expect-database"] || !values.batch
    : values.admin || values["expect-database"]) ||
  (values.mapping && !values.batch)
)
  throw new Error(
    "Usage: ops:catalog-v1 FILE [--batch UUID [--mapping FILE] [--apply --admin EMAIL --expect-database NAME]]"
  );
const bytes = await readFile(file);
const snapshot = readCatalogV1(bytes);
if (!values.batch) {
  console.log({
    products: snapshot.products.length,
    visible: snapshot.products.filter((p) => p.visible).length,
    media: snapshot.products.reduce((n, p) => n + p.media.length, 0),
    relations: snapshot.products.reduce((n, p) => n + p.relations.length, 0)
  });
} else {
  const batchId = z.string().uuid().parse(values.batch);
  const decisions = values.mapping
    ? z
        .record(z.string().regex(/^at-\d+$/), z.union([z.literal("new"), z.string().uuid()]))
        .parse(JSON.parse(await readFile(values.mapping, "utf8")))
    : undefined;
  if (!process.env.DATABASE_MIGRATOR_URL) throw new Error("Set DATABASE_MIGRATOR_URL explicitly.");
  const connection = connectMigratorDatabase();
  try {
    if (values.apply) {
      const current = await connection.db.execute<{ name: string }>(sql`SELECT current_database() AS name`);
      if (current.rows[0]?.name !== values["expect-database"])
        throw new Error("Connected database differs from the expected name.");
    }
    console.log(
      JSON.stringify(
        await reconcileCatalogV1(connection.db, bytes, { batchId, decisions, adminEmail: values.admin }),
        null,
        2
      )
    );
  } finally {
    await connection.close();
  }
}
