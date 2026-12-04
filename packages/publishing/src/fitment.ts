import { sql } from "drizzle-orm";
import type { DbExecutor } from "@khidi/db";
import {
  findConfidentialPhrase,
  getCanonicalConfidentialTerms,
  isPublicCanonicalText,
} from "@khidi/products";

type FeedProduct = {
  id: string;
  product_type: string;
  relations: { type: string; product_id: string; reason?: string }[];
};
type Reviewed = {
  external: string;
  kind: "part" | "model";
  state: string;
  engine: string | null;
  tire: string | null;
  axle: string | null;
  targets: string[];
  reviewed_at: string;
  type: string;
};
const modelTypes = new Set(["MOTOBLOCK", "BRUSHCUTTER", "WATER_PUMP", "SPRAYER", "GENERATOR"]);

/** Scope both ends after the final assortment (including a hybrid handover) is known. */
export async function reviewedFitment<T extends FeedProduct>(
  db: DbExecutor,
  products: T[],
  generated: string,
) {
  const visible = new Map(products.map((p) => [p.id, p]));
  const decisions = products.length
    ? (
        await db.execute<Reviewed>(sql`
    SELECT COALESCE(i.external_id,'p-'||replace(r.sku_id::text,'-','')) AS external,
      COALESCE(i.baseline->>'product_type',pt.key) AS type,r.kind,r.state,r.engine,r.tire,r.axle,r.reviewed_at,
      ARRAY(SELECT COALESCE(m.external_id,'p-'||replace(target::text,'-',''))
        FROM unnest(r.target_ids) target LEFT JOIN catalog_v1_items m ON m.sku_id=target) AS targets
    FROM fitment_reviews r JOIN skus s ON s.id=r.sku_id LEFT JOIN product_types pt ON pt.id=s.product_type_id
    LEFT JOIN catalog_v1_items i ON i.sku_id=r.sku_id
    WHERE COALESCE(i.external_id,'p-'||replace(r.sku_id::text,'-','')) IN
      (SELECT jsonb_array_elements_text(${JSON.stringify([...visible.keys()])}::jsonb))`)
      ).rows
    : [];
  const byId = new Map(decisions.map((r) => [r.external, r]));
  const terms = decisions.length ? await getCanonicalConfidentialTerms(db) : [];
  let latest = Date.parse(generated);
  const result = products.map((p) => {
    const d = byId.get(p.id);
    if (!d) return p;
    latest = Math.max(latest, new Date(d.reviewed_at).getTime());
    if (
      !["confirmed", "partial"].includes(d.state) ||
      d.type !== p.product_type ||
      (d.kind === "model") !== modelTypes.has(p.product_type)
    )
      return p;
    const fits =
      d.kind === "part"
        ? d.targets
            .filter(
              (id) =>
                modelTypes.has(visible.get(id)?.product_type ?? "") &&
                !p.relations.some((r) => r.type === "fits" && r.product_id === id),
            )
            .map((id) => ({
              type: "fits",
              product_id: id,
              reason: "ამ მოდელთან თავსებადობა გადამოწმებულია.",
            }))
        : [];
    return {
      ...p,
      relations: [...p.relations, ...fits],
      reviewed_fitment: {
        kind: d.kind,
        engine:
          d.engine && isPublicCanonicalText(d.engine) && !findConfidentialPhrase(d.engine, terms)
            ? d.engine
            : null,
        tire: d.tire,
        axle: d.axle,
      },
    };
  });
  return { products: result, generated_at: new Date(latest).toISOString() };
}
