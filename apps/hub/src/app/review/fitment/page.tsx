import { getDb } from "@khidi/db";
import { fitmentQueue } from "@khidi/catalog-review/fitment";
import { reviewRoles } from "@khidi/catalog-review";
import { requirePageAuth } from "../../../lib/session.ts";
import { FitmentWorkspace } from "../../../components/fitment-workspace.tsx";

export const dynamic = "force-dynamic";
export default async function FitmentPage() {
  const principal = await requirePageAuth({ allowedRoles: [...reviewRoles] });
  return <FitmentWorkspace initial={await fitmentQueue(getDb(), principal)} />;
}
