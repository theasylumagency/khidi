import { claimPairing, pairingStatus, readPairingBearer } from "@khidi/auth";
import { getDb } from "@khidi/db";
import { AppError } from "@khidi/shared";
import { readBoundedJson } from "@khidi/shared/input-limits";
import { assertStorefrontRequestHost } from "../../../../../lib/host-isolation.ts";
import { apiJson, storefrontApiError } from "../../../../../lib/storefront-api.ts";

export async function POST(request: Request) {
  try {
    assertStorefrontRequestHost(request);
    const credential = readPairingBearer(request.headers.get("authorization"));
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
      throw new AppError("VALIDATION_ERROR", "JSON required.");
    }
    const result = await claimPairing(getDb(), credential, request.headers.get("idempotency-key") ?? "",
      await readBoundedJson(request, 8192));
    return apiJson(result.body, result.status);
  } catch (error) { return storefrontApiError(error); }
}

export async function GET(request: Request) {
  try {
    assertStorefrontRequestHost(request);
    const credential = readPairingBearer(request.headers.get("authorization"));
    return apiJson(await pairingStatus(getDb(), credential));
  } catch (error) { return storefrontApiError(error); }
}
