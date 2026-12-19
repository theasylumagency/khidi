import { getDb } from "@khidi/db";
import { readCategoryWorkspace } from "@khidi/products";
import { CategoryWorkspace } from "../../../components/category-workspace.tsx";
import { isSharedWarehouseBrowser, requirePageAuth } from "../../../lib/session.ts";
import "../../../components/category-workspace.css";

export const dynamic = "force-dynamic";

export default async function CategoriesPage() {
  const principal = await requirePageAuth({ allowedRoles: ["ADMIN"] });
  const [workspace, sharedDevice] = await Promise.all([
    readCategoryWorkspace(getDb(), { userId: principal.userId }),
    isSharedWarehouseBrowser()
  ]);
  return <CategoryWorkspace workspace={workspace} sharedDevice={sharedDevice} />;
}
