import Link from "next/link";
import { t } from "@khidi/i18n";
import { getDb } from "@khidi/db";
import { getTechnicalSynonyms, listTechnicalTermGroups } from "@khidi/products";
import { requirePageAuth } from "../../lib/session.ts";
import { TechnicalSynonymsForm } from "../../components/technical-synonyms-form.tsx";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  await requirePageAuth({ allowedRoles: ["ADMIN"] });
  const terms = listTechnicalTermGroups(await getTechnicalSynonyms(getDb()))
    .map(({ group, unit, aliases }) => ({ group, unit, aliases }));

  return (
    <div className="hub-stack">
      <TechnicalSynonymsForm terms={terms} />
      <section className="hub-panel">
        <h1 style={{ margin: "0 0 0.75rem 0", fontSize: "1.35rem" }}>
          {t("settings.operating_model_title", "ka")}
        </h1>
        <div
          style={{
            background: "#f8fafc",
            borderLeft: "4px solid #15803d",
            padding: "1rem 1.25rem",
            borderRadius: "8px",
            display: "grid",
            gap: "0.75rem",
            lineHeight: 1.6
          }}
        >
          <div>{t("settings.operating_model_rule1", "ka")}</div>
          <div>{t("settings.operating_model_rule2", "ka")}</div>
          <div>{t("settings.operating_model_rule3", "ka")}</div>
          <div>{t("inventory.counts_disabled")}</div>
          <Link href="/inventory">{t("inventory.title")}</Link>
        </div>
      </section>

    </div>
  );
}
