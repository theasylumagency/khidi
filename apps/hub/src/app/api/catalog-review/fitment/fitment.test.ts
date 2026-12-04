import { expect, it, vi } from "vitest";
import { createUuidV7 as uuid } from "@khidi/shared";
import { emptyFacts } from "@khidi/catalog-review/fitment-fields";

const mocks = vi.hoisted(() => ({ principal: vi.fn(), save: vi.fn() }));
vi.mock("../../../../lib/session.ts", () => ({ getCurrentPrincipal: mocks.principal }));
vi.mock("@khidi/catalog-review/fitment", () => ({ saveFitment: mocks.save }));
import { POST } from "./route.ts";

it("accepts a bounded JSON object containing the selected decisions", async () => {
  const principal = { userId: uuid(), role: "ADMIN", authMethod: "OFFICE_PASSWORD_TOTP" };
  const key = uuid();
  const decisions = [
    { sku: uuid(), version: 0, state: "partial", facts: { ...emptyFacts(), engine: "170F" } },
  ];
  mocks.principal.mockResolvedValue(principal);
  mocks.save.mockResolvedValue({ body: { saved: 1 }, status: 200 });
  const response = await POST(
    new Request("http://localhost:3100/api/catalog-review/fitment", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3100",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({ decisions }),
    }),
  );
  expect(response.status).toBe(200);
  expect(mocks.save).toHaveBeenCalledWith(expect.anything(), principal, key, decisions);
});
