import { renderToStaticMarkup } from "react-dom/server";
import { usePathname } from "next/navigation";
import { expect, it, vi } from "vitest";
import { getNavigationForRole } from "@khidi/i18n";
import { USER_ROLES, type UserRole } from "@khidi/shared";
import { HubNavigation } from "./hub-navigation.tsx";
import { WorkspaceBar } from "./workspace-bar.tsx";

vi.mock("next/navigation", () => ({ usePathname: vi.fn() }));

function sidebar(role: UserRole, path: string) {
  vi.mocked(usePathname).mockReturnValue(path);
  return renderToStaticMarkup(
    <HubNavigation items={getNavigationForRole(role)} userId="test" name="Test" role={role}
      showSecurity={false} logout={null} diagnostics={false} />
  );
}

it("places the administrator's categories link immediately after products", () => {
  const html = sidebar("ADMIN", "/products/categories");
  const links = [...html.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map(match => match[1]);
  expect(links).toContain("/products");
  expect(links.filter(href => href === "/products/categories")).toHaveLength(1);
  expect(links[links.indexOf("/products") + 1]).toBe("/products/categories");
  expect(html).toContain("კატეგორიები");
});

it.each([
  ["/products/categories", "/products/categories", "კატეგორიები"],
  ["/products/categories/", "/products/categories", "კატეგორიები"],
  ["/products", "/products", "პროდუქტები"],
  ["/products/sku-1", "/products", "პროდუქტები"],
  ["/products/configuration", "/products", "პროდუქტები"]
])("keeps one active link and a matching breadcrumb on %s", (path, href, label) => {
  const html = sidebar("ADMIN", path);
  const active = html.match(/<a\b[^>]*aria-current="page"[^>]*>/g) ?? [];
  expect(active).toHaveLength(1);
  expect(active[0]).toContain(`href="${href}"`);
  expect(renderToStaticMarkup(<WorkspaceBar items={getNavigationForRole("ADMIN")} />)).toContain(label);
});

it.each(USER_ROLES.filter(role => role !== "ADMIN"))("hides category management from %s", role => {
  expect(sidebar(role, "/")).not.toContain('href="/products/categories"');
});
