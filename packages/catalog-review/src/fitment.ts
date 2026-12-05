import { sql } from "drizzle-orm";
import type { AuthenticatedPrincipal } from "@khidi/auth";
import type { AppDatabase, DbExecutor } from "@khidi/db";
import { executeIdempotent, withDomainTransaction } from "@khidi/domain";
import { AppError } from "@khidi/shared";
import seeds from "./fitment-suggestions.json" with { type: "json" };
import { fitmentProfile } from "./fitment-profile.ts";
import { emptyFacts, factsInput, fitFields, fitmentBatch, type FitDecision, type FitField, type FitRow } from "./fitment-fields.ts";

const machines = ["MOTOBLOCK", "BRUSHCUTTER", "WATER_PUMP", "SPRAYER", "GENERATOR"];
const parts = [
  "TRAILER",
  "AGRI_ATTACHMENT",
  "IRRIGATION_ACCESSORY",
  "TIRE",
  "TUBE",
  "WHEEL_RIM",
  "ENGINE",
  "SPARE_PART",
  "ACCESSORY",
  "CONSUMABLE",
];
type Hint = {
  fields?: FitField[];
  group: FitRow["group"];
  note?: string;
  engine?: string;
  tire?: string;
  frontTire?: string;
  rearTire?: string;
  wheelType?: "რკინის ბორბლები";
  axle?: "მსხვილი" | "წვრილი";
  targets?: string[];
};
const suggestions = seeds as Record<string, Hint>;
type Entry = {
  sku: string;
  external: string;
  code: string;
  name: string;
  type: string;
  brand: string | null;
  model: string | null;
  specs: { key: string; value: string }[];
  attributes: Record<string, unknown>;
  state: FitDecision["state"] | null;
  engine: string | null;
  tire: string | null;
  axle: FitRow["facts"]["axle"];
  front_tire: string | null;
  rear_tire: string | null;
  wheel_type: FitRow["facts"]["wheelType"];
  review_note: string | null;
  target_ids: string[] | null;
  version: number | null;
  saved_kind: FitRow["kind"] | null;
};

function suggest(entry: Entry, raw: Record<string, unknown>): Hint {
  const known = suggestions[entry.external];
  if (known) return known;
  // A replacement engine or a trailer's own wheel describes the item itself.
  // Only offer dimensions on parts where they are relevant to the lookup.
  const wheel = ["TIRE", "TUBE", "WHEEL_RIM", "MOTOBLOCK"].includes(entry.type);
  const tire = wheel ? factsInput.shape.tire.safeParse(raw.tire_size) : null;
  const engine = factsInput.shape.engine.safeParse(raw.engine_model);
  const hint: Hint = { group: "fill" };
  if (tire?.success && tire.data) hint.tire = tire.data;
  if ((entry.type === "ENGINE" || machines.includes(entry.type)) && engine.success && engine.data)
    hint.engine = engine.data;
  if (hint.tire || hint.engine) hint.group = "auto";
  return hint;
}

export async function fitmentQueue(db: DbExecutor, principal: AuthenticatedPrincipal): Promise<FitRow[]> {
  if (!["ADMIN", "CATALOG_REVIEWER"].includes(principal.role) || principal.authMethod === "WAREHOUSE_PIN")
    throw new AppError("FORBIDDEN", "Office review required.");
  const scope =
    principal.role === "ADMIN"
      ? sql`true`
      : sql`EXISTS (
    SELECT 1 FROM catalog_review_assignments a JOIN catalog_v1_source src ON src.batch_id=a.batch_id
    WHERE a.user_id=${principal.userId} AND v.sku_id IS NOT NULL)`;
  const entries = (
    await db.execute<Entry>(sql`
    SELECT s.id AS sku, COALESCE(v.external_id,'p-'||replace(s.id::text,'-','')) AS external,
      s.internal_sku AS code, COALESCE(v.approved_fields->'name'->>0,s.display_name_ka,v.baseline->>'name',s.model_code,s.internal_sku) AS name,
      COALESCE(v.baseline->>'product_type',pt.key) AS type, COALESCE(v.baseline->>'brand',s.brand) AS brand,
      COALESCE(v.baseline->>'model',s.model_code) AS model, COALESCE(v.baseline->'specs','[]') AS specs,
      COALESCE(v.baseline->'attributes','{}'::jsonb) || s.type_attributes_json AS attributes, r.state,r.engine,r.tire,r.axle,r.front_tire,r.rear_tire,r.wheel_type,r.review_note,r.target_ids,r.version,r.kind AS saved_kind
    FROM skus s LEFT JOIN product_types pt ON pt.id=s.product_type_id
    LEFT JOIN catalog_v1_editorial v ON v.sku_id=s.id LEFT JOIN catalog_feedback_entries f ON f.id=v.submission_id
    LEFT JOIN fitment_reviews r ON r.sku_id=s.id
    WHERE s.lifecycle_state <> 'ARCHIVED' AND COALESCE(v.baseline->>'visible','true')='true'
      AND (f.response->>'assortment') IS DISTINCT FROM 'DISCONTINUED' AND ${scope}
      AND COALESCE(v.baseline->>'product_type',pt.key) IN (${sql.join(
        [...machines, ...parts].map((t) => sql`${t}`),
        sql`,`,
      )})
    ORDER BY name,s.internal_sku`)
  ).rows;
  const byExternal = new Map(
    entries
      .filter((e) => machines.includes(e.type) && e.brand && e.model?.trim())
      .map((e) => [e.external, e.sku]),
  );
  const modelIds = new Set(byExternal.values());
  return entries.flatMap((e) => {
    const kind = machines.includes(e.type) ? "model" : "part";
    if (kind === "model" && !byExternal.has(e.external)) return [];
    const attributes = { ...Object.fromEntries(e.specs.map(s => [s.key, s.value])), ...e.attributes };
    const hint = suggest(e, attributes);
    const profile = fitmentProfile(e.type, attributes, hint);
    const modelOnly = kind === "model" && profile.fields.length === 0;
    const saved = e.saved_kind === kind;
    return [
      {
        sku: e.sku,
        external: e.external,
        code: e.code,
        name: e.name,
        kind,
        type: e.type,
        fields: profile.fields,
        optionalEngine: profile.optionalEngine ?? false,
        group: modelOnly ? "unneeded" as const : hint.group,
        note: modelOnly ? "" : hint.note ?? "",
        reviewNote: saved ? e.review_note ?? "" : "",
        suggestedTargets: (hint.targets ?? []).flatMap((id) => byExternal.get(id) ?? []),
        facts: {
          engine: profile.fields.includes("engine") ? (saved ? e.engine : hint.engine ?? null) : null,
          tire: profile.fields.includes("tire") ? (saved ? e.tire : hint.tire ?? null) : null,
          frontTire: profile.fields.includes("frontTire") ? (saved ? e.front_tire : hint.frontTire ?? null) : null,
          rearTire: profile.fields.includes("rearTire") ? (saved ? e.rear_tire : hint.rearTire ?? null) : null,
          wheelType: profile.fields.includes("wheelType") ? (saved ? e.wheel_type ?? (e.tire === "რკინის ბორბლები" ? e.tire : null) : hint.wheelType ?? null) : null,
          axle: profile.fields.includes("axle") ? (saved ? e.axle : hint.axle ?? null) : null,
          targets: saved ? (e.target_ids ?? []).filter((id) => modelIds.has(id)) : [],
        },
        version: e.version ?? 0,
        state: saved && e.state ? e.state : "pending",
      },
    ];
  });
}

export async function saveFitment(
  db: AppDatabase,
  principal: AuthenticatedPrincipal,
  key: string,
  input: FitDecision[],
) {
  const decisions = fitmentBatch.parse(input);
  return executeIdempotent(
    db,
    { scope: "fitment:" + principal.userId, idempotencyKey: key, payload: decisions },
    (tx) =>
      withDomainTransaction(tx, { userId: principal.userId }, async (ctx) => {
        // Serialize review changes, including the first insert for previously unseen SKUs.
        await ctx.tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('fitment-review',0))`);
        const queue = await fitmentQueue(ctx.tx, principal);
        const rows = new Map(queue.map((r) => [r.sku, r]));
        if (new Set(decisions.map((d) => d.sku)).size !== decisions.length)
          throw new AppError("VALIDATION_ERROR", "Duplicate SKU.");
        for (const d of decisions) {
          const row = rows.get(d.sku);
          if (!row) throw new AppError("NOT_FOUND", "Unavailable SKU.");
          if (row.version !== d.version) throw new AppError("CONFLICT", "Decision has changed.");
          const active = d.state === "confirmed" || d.state === "partial";
          const facts = active || d.state === "deferred" ? d.facts : emptyFacts();
          if (fitFields.some(field => facts[field] != null && !row.fields.includes(field)))
            throw new AppError("VALIDATION_ERROR", "Field does not apply to this item.");
          if (row.kind === "model" && (d.state === "outside" ||
            (d.state === "unneeded" && row.fields.length > 0 && !row.optionalEngine)))
            throw new AppError("VALIDATION_ERROR", "Decision does not apply to this model.");
          if (d.state === "confirmed" && row.fields.includes("frontTire") && (!facts.frontTire || !facts.rearTire))
            throw new AppError("VALIDATION_ERROR", "Confirm both tire positions or keep the decision open.");
          if (active && !fitFields.some(field => facts[field]) && !facts.targets.length)
            throw new AppError("VALIDATION_ERROR", "Select a fact or model.");
          if (
            facts.targets.length &&
            (row.kind !== "part" || facts.targets.some((id) => rows.get(id)?.kind !== "model"))
          )
            throw new AppError("VALIDATION_ERROR", "Invalid model selection.");
          const targets = [...new Set(facts.targets)];
          // A batch-assigned reviewer can edit only the model links visible to them.
          if (principal.role === "CATALOG_REVIEWER" && active && row.kind === "part" && row.version) {
            const prior = await ctx.tx.execute<{ target_ids: string[] }>(
              sql`SELECT target_ids FROM fitment_reviews WHERE sku_id=${row.sku}`,
            );
            targets.push(...(prior.rows[0]?.target_ids ?? []).filter((id) => !rows.has(id)));
          }
          const reviewNote = d.state === "deferred" || d.state === "partial" ? (d.reviewNote ?? row.reviewNote) || null : null;
          await ctx.tx
            .execute(sql`INSERT INTO fitment_reviews(sku_id,kind,state,engine,tire,axle,front_tire,rear_tire,wheel_type,review_note,target_ids,version)
          VALUES (${row.sku},${row.kind},${d.state},${facts.engine},${facts.tire},${facts.axle},
            ${facts.frontTire ?? null},${facts.rearTire ?? null},${facts.wheelType ?? null},${reviewNote},
            ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(targets)}::jsonb)::uuid),${d.version + 1})
          ON CONFLICT (sku_id) DO UPDATE SET kind=excluded.kind,state=excluded.state,engine=excluded.engine,
            tire=excluded.tire,axle=excluded.axle,front_tire=excluded.front_tire,rear_tire=excluded.rear_tire,
            wheel_type=excluded.wheel_type,review_note=excluded.review_note,target_ids=excluded.target_ids,version=excluded.version,reviewed_at=clock_timestamp()`);
          await ctx.recordAudit({
            action: "FITMENT_REVIEWED",
            entityType: "sku",
            entityId: row.sku,
            after: { state: d.state, version: d.version + 1, ...facts, targets, reviewNote },
          });
          await ctx.emitOutboxEvent({
            eventType: "PRODUCT_UPDATED",
            aggregateType: "sku",
            aggregateId: row.sku,
            payload: {},
            consumers: ["publishing"],
          });
        }
        return { status: 200, body: { saved: decisions.length } };
      }),
  );
}
