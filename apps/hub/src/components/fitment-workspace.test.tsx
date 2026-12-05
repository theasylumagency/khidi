import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { emptyFacts, type FitRow } from "@khidi/catalog-review/fitment-fields";
import { t } from "@khidi/i18n";
import { FitmentEditor } from "./fitment-workspace.tsx";

const generator: FitRow = {
  sku: "generator", external: "at-8559", code: "KH-000175", name: "AMUR YH6800EH",
  kind: "model", type: "GENERATOR", fields: ["engine"], optionalEngine: false, group: "auto",
  note: "", facts: { ...emptyFacts(), engine: "188F" }, suggestedTargets: [], state: "pending", version: 0,
};
const renderCard = (patch: Partial<FitRow> = {}) => renderToStaticMarkup(
  <FitmentEditor row={{ ...generator, ...patch }} models={[]} busy={false} save={async () => {}} close={() => {}} />,
);

it("offers a single engine question for a new or partially saved combustion machine", () => {
  for (const state of ["pending", "partial"] as const) {
    const html = renderCard({ state });
    expect(html).toContain(t("fit.engineQuestion").replace("{code}", "188F"));
    expect(html).toContain(t("fit.confirmFacts"));
    expect(html).toContain(t("fit.defer"));
    for (const key of ["fit.tire", "fit.axle", "fit.savePartial"] as const)
      expect(html).not.toContain(t(key));
  }
});

it("distinguishes a model-only card from a motoblock with measurements still to check", () => {
  const model = renderCard({ type: "SPRAYER", fields: [], group: "unneeded", facts: emptyFacts() });
  expect(model).toContain(t("fit.modelOnlyHelp"));
  expect(model).not.toContain("<input");
  expect(model).toContain('class="fit-primary"');
  const motoblock = renderCard({ type: "MOTOBLOCK", fields: ["engine", "tire", "axle"] });
  for (const key of ["fit.engine", "fit.tire", "fit.axle", "fit.savePartial"] as const)
    expect(motoblock).toContain(t(key));
});

it("displays both tire positions and retains the private follow-up question", () => {
  const html = renderCard({ fields: ["engine", "frontTire", "rearTire"], reviewNote: "rear marking?",
    facts: { ...emptyFacts(), engine: "195F", frontTire: "4.00-10" } });
  for (const text of [t("fit.frontTire"), t("fit.rearTire"), "rear marking?"]) expect(html).toContain(text);
  expect(html).not.toContain(t("fit.axle"));
  expect(html).toMatch(/class="fit-primary" disabled/);
});
