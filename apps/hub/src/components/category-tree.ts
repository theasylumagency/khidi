import type { readCategoryWorkspace } from "@khidi/products";

export type Workspace = Awaited<ReturnType<typeof readCategoryWorkspace>>;
export type Category = Workspace["categories"][number];
export type CategoryRow = Category & { path: string; ancestry: string[]; first: boolean; last: boolean };

/** Use stable keys for tie-breaking, just like the sibling move operation. */
export function categoryTree(categories: Category[]) {
  const groups = new Map<string | null, Category[]>();
  for (const row of categories) {
    if (row.archived) continue;
    const siblings = groups.get(row.parentId) ?? [];
    siblings.push(row);
    groups.set(row.parentId, siblings);
  }
  const rows: CategoryRow[] = [];
  function visit(parent: string | null, ancestry: string[], names: string[]) {
    const group = groups.get(parent) ?? [];
    group.sort((a, b) => a.sortOrder - b.sortOrder || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    group.forEach((c, i) => {
      const path = [...names, c.nameKa];
      rows.push({ ...c, ancestry, path: path.join(" › "), first: i === 0, last: i === group.length - 1 });
      visit(c.id, [...ancestry, c.id], path);
    });
  }
  visit(null, [], []);
  return rows;
}

export function parentOptions(rows: CategoryRow[], current?: CategoryRow) {
  const subtreeHeight = current
    ? Math.max(...rows.filter(row => row.ancestry.includes(current.id)).map(row => row.ancestry.length - current.ancestry.length), 0)
    : 0;
  return rows.filter(row =>
    row.ancestry.length + subtreeHeight < 4 &&
    (!current || (row.id !== current.id && !row.ancestry.includes(current.id)))
  );
}
