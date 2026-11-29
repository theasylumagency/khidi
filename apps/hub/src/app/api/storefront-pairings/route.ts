import { assertRoleAllowed, managePairing } from "@khidi/auth";
import { getDb } from "@khidi/db";
import { AppError } from "@khidi/shared";
import { readBoundedJson } from "../../../lib/request-body.ts";
import { scanningErrorResponse } from "../../../lib/scanning-response.ts";
import { getCurrentPrincipal } from "../../../lib/session.ts";

export async function POST(request: Request) {
  try {
    const admin = await getCurrentPrincipal();
    if (!admin) throw new AppError("UNAUTHORIZED", "Login required.");
    assertRoleAllowed(admin, ["ADMIN"]);
    const body = await readBoundedJson(request, 4096);
    const result = await managePairing(getDb(), admin, request.headers.get("idempotency-key") ?? "", body);
    return Response.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return scanningErrorResponse(error); }
}
