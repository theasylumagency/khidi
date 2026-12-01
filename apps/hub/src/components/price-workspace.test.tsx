import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { t } from "@khidi/i18n";
import { PriceWorkspace } from "./price-workspace.tsx";
import { PricePreview, formatPercent, type PricePreviewRow } from "./price-preview.tsx";
import { ProductPricePanel } from "./product-price-panel.tsx";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const row = (patch: Partial<PricePreviewRow>): PricePreviewRow => ({ skuId: "a", storefrontId: "s", kind: "SET", basePriceMinor: 200000, currency: "GEL",
  vatIncluded: true, expectedPriceId: null, previous: { kind: "SET", basePriceMinor: 125000 }, deltaMinor: 75000, differenceRatio: 0.6, largeChange: true, unchanged: false, ...patch });

it("shows the current price, the missing-price state and no per-row VAT or set/withdraw selectors", () => {
  const html = renderToStaticMarkup(<PriceWorkspace storefrontId="s" canEdit stores={[{ id: "s", label: "Store" }]} rows={[
    { skuId: "a", code: "KH-000001", name: "Priced", typeName: "Motoblock", amount: 125000, vatIncluded: true, expectedPriceId: "p", setAt: "2026-12-01T06:00:00.000Z", author: "Lika" },
    { skuId: "b", code: "KH-000002", name: "Unpriced", typeName: "", amount: null, vatIncluded: null, expectedPriceId: null, setAt: null, author: "" }
  ]} />);
  expect(html).toContain("1 250,00 ₾");
  expect(html).toContain(t("prices.none"));
  expect(html).toContain("01.12.2026 · Lika");
  expect(html).toContain(t("prices.withdraw"));
  expect(html).not.toContain(t("pricing.set"));
  expect(html).not.toContain(t("pricing.default_vat"));
  // Nothing is pending until a value is typed, so the save bar is absent.
  expect(html).not.toContain(t("prices.review"));
});

it("asks for a reason and an explicit confirmation before saving a large change or a withdrawal", () => {
  const html = renderToStaticMarkup(<PricePreview rows={[row({}), row({ skuId: "b", kind: "WITHDRAWN", basePriceMinor: undefined, deltaMinor: null, differenceRatio: null, largeChange: false })]}
    names={{ a: "KH-000001 · A", b: "KH-000002 · B" }} busy={false} onCommit={() => {}} onCancel={() => {}} />);
  expect(html).toContain(t("prices.flag_large"));
  expect(html).toContain(t("prices.flag_withdraw"));
  expect(html).toContain(t("prices.reason_required"));
  expect(html).toContain(t("prices.confirm_large"));
  expect(html).toContain("+60%");
  expect(formatPercent(-0.125)).toBe("−12,5%");
});

it("lists every storefront on the product page, priced or not", () => {
  const html = renderToStaticMarkup(<ProductPricePanel skuId="a" productName="A" canEdit admin archived={false} stores={[
    { storefrontId: "s1", name: "First", defaultVat: true, expectedPriceId: "p", current: { amount: 98050, vatIncluded: true, setAt: "2026-12-01T06:00:00.000Z", author: "George" } },
    { storefrontId: "s2", name: "Second", defaultVat: false, expectedPriceId: null, current: null }
  ]} />);
  expect(html).toContain("980,50 ₾");
  expect(html).toContain(t("prices.vat_included_short"));
  expect(html).toContain(t("prices.set_first"));
  expect(html).toContain(t("prices.edit"));
});
