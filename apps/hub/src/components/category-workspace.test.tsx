import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { t } from "@khidi/i18n";
import { categoryTree, parentOptions, type Category } from "./category-tree.ts";
import { CategoryWorkspace } from "./category-workspace.tsx";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

function category(id: string, parentId: string | null = null, order = 10): Category {
  return { id, parentId, sortOrder: order, nameKa: id, nameEn: id, key: id, archived: false,
    skuCount: 0, defaultTypeCount: 0, otherReferences: 0 };
}

it("keeps siblings in their own branch and rejects cycles or placements that overflow the subtree depth", () => {
  const rows = categoryTree([
    category("B"), category("A"), category("C", "A"), category("D", "A", 1),
    category("E", "C"), category("F", "E"), category("G", "F"),
    { ...category("old"), archived: true }
  ]);
  expect(rows.map(r => r.id)).toEqual(["A", "D", "C", "E", "F", "G", "B"]);
  expect(rows[2]).toMatchObject({ path: "A › C", first: false, last: true });
  expect(parentOptions(rows, rows[0])).toEqual([]);
  expect(parentOptions(rows, rows[2]).map(r => r.id)).toEqual(["A", "B"]);
  expect(parentOptions(rows).map(r => r.id)).not.toContain("G");
});

it("shows only active branches as destinations, lists unassigned items and keeps archived nodes recoverable", () => {
  const html = renderToStaticMarkup(<CategoryWorkspace sharedDevice={false} workspace={{
    revision: "version",
    categories: [category("Parent"), category("Child", "Parent"), { ...category("Archived"), archived: true }],
    products: [
      { id: "x", internalSku: "KH-000001", categoryId: "Child", displayNameKa: "Example", modelCode: null },
      { id: "y", internalSku: "KH-000002", categoryId: "internal", displayNameKa: null, modelCode: "M2" }
    ]
  }} />);
  expect(html).toContain("Parent › Child");
  expect(html).toContain("KH-000002");
  expect(html).toContain(t("categories.unassigned"));
  expect(html).toContain(t("categories.restore"));
  expect(html).toContain(t("categories.add"));
  expect(html).not.toContain('title="Archived"');
});
