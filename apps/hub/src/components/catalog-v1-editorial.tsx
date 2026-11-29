import Link from "next/link";
import { t, type TranslationKey } from "@khidi/i18n";
import type { readCatalogEditorial, ReviewedFields } from "@khidi/products/catalog-v1";

function selectedValue(
  key: keyof ReviewedFields,
  value: string,
  position: number,
  reviewId: string | null
) {
  if (key === "photos" && reviewId)
    return (
      <a href={`/api/catalog-review/photo/${reviewId}/${value}`}>
        {t("review.photo")} {position + 1}
      </a>
    );
  if (key === "links") {
    const [kind, wp] = value.split(":");
    return t(`store.relation.${kind}` as TranslationKey) + " · #" + wp;
  }
  return value;
}

export function CatalogV1Editorial({
  item
}: {
  item: NonNullable<Awaited<ReturnType<typeof readCatalogEditorial>>>;
}) {
  const { baseline, approved_fields: fields, review_id } = item;
  return (
    <section className="hub-panel hub-stack">
      <h2>{t("catalogV1.title")}</h2>
      <p>
        {item.external_id} · {t(`catalogV1.${item.editorial_state}`)}
        {item.author && ` · ${item.author} · #${item.revision}`}
      </p>
      <details>
        <summary>
          {t("catalogV1.baseline")} · {baseline.name}
        </summary>
        <p>{baseline.description}</p>
        <ul>
          {baseline.specs.map((s, i) => (
            <li key={i}>
              {s.label} · {s.value}
            </li>
          ))}
        </ul>
        <p>
          {t("catalogV1.quality")} · {baseline.data_quality.score}/100
        </p>
        <ul>
          {item.issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      </details>
      {Object.keys(fields).length > 0 && (
        <dl>
          {(Object.keys(fields) as (keyof ReviewedFields)[]).map((key) => (
            <div key={key}>
              <dt>{t(`pilot.target.${key}`)}</dt>
              <dd>
                {fields[key]?.length
                  ? fields[key]!.map((v, i) => <div key={i}>{selectedValue(key, v, i, review_id)}</div>)
                  : t("store.unneeded")}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {review_id && item.in_round && <Link href={`/review/${review_id}`}>{t("catalogV1.open")}</Link>}
    </section>
  );
}
