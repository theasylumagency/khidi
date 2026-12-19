import { NextResponse } from "next/server";
import { assertRecentStrongAuth } from "@khidi/auth";
import { getDb } from "@khidi/db";
import { categoryChangeSchema, saveCategoryChange } from "@khidi/products";
import { AppError } from "@khidi/shared";
import { readBoundedJson } from "../../../../lib/request-body.ts";
import { scanningErrorResponse } from "../../../../lib/scanning-response.ts";
import { getCurrentPrincipal } from "../../../../lib/session.ts";

export async function POST(request: Request) {
  try {
    const principal = await getCurrentPrincipal();
    if (!principal) throw new AppError("UNAUTHORIZED", "Login required.");
    if (principal.role !== "ADMIN") throw new AppError("FORBIDDEN", "Admin required.");

    // 500 UUIDs plus the destination, revision and JSON framing.
    const input = categoryChangeSchema.safeParse(await readBoundedJson(request, 32 * 1024));
    const key = request.headers.get("Idempotency-Key") ?? "";
    if (!input.success || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)) {
      throw new AppError("VALIDATION_ERROR", "Invalid category request.");
    }
    const db = getDb();
    await assertRecentStrongAuth(db, principal);
    // The domain service wraps every write in executeIdempotent. Verify the
    // locked session again there, before applying any changes to the catalog.
    const result = await saveCategoryChange(db, { userId: principal.userId }, key, input.data,
      tx => assertRecentStrongAuth(tx, principal));
    return NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return scanningErrorResponse(error);
  }
}
