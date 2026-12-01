import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { t } from "@khidi/i18n";
import { InventoryWorkspace } from "./inventory-workspace.tsx";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

it("lists every product with an inline limit field, protected quantities and open requests, without per-row confirm buttons", () => {
  const html = renderToStaticMarkup(<InventoryWorkspace storefrontId="s" requests={[{ id: "r", allocationId: "a1", status: "OPEN" }]} rows={[
    { skuId: "x", code: "KH-000001", name: "Declared", allocationId: "a1", availableToSell: 4, reserved: 1, committed: 2, minimumStock: 2, status: "LOW_STOCK" },
    { skuId: "y", code: "KH-000002", name: "New", allocationId: null, availableToSell: 0, reserved: 0, committed: 0, minimumStock: 0, status: "NORMAL" }
  ]} />);
  expect(html).toContain(t("stock.summary").replace("{total}", "2").replace("{declared}", "1").replace("{undeclared}", "1"));
  expect(html).toContain(t("inventory.undeclared"));
  expect(html).toContain("1 / 2");
  expect(html).toContain(t("stock.open_request").replace("{count}", "1"));
  expect(html).toContain(t("inventory.status.LOW_STOCK"));
  expect(html).not.toContain(t("inventory.confirm"));
  // Nothing is pending until a value is typed.
  expect(html).not.toContain(t("stock.review"));
});
