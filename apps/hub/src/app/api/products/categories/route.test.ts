import { beforeEach, expect, it, vi } from "vitest";
import { AppError } from "@khidi/shared";
import { POST } from "./route.ts";

const mocks = vi.hoisted(() => ({
  getCurrentPrincipal: vi.fn(), assertRecentStrongAuth: vi.fn(), saveCategoryChange: vi.fn()
}));
vi.mock("../../../../lib/session.ts", () => ({ getCurrentPrincipal: mocks.getCurrentPrincipal }));
vi.mock("@khidi/auth", () => ({ assertRecentStrongAuth: mocks.assertRecentStrongAuth }));
vi.mock("@khidi/db", () => ({ getDb: () => "database" }));
vi.mock("@khidi/products", () => ({
  saveCategoryChange: mocks.saveCategoryChange,
  categoryChangeSchema: { safeParse: (data: unknown) => ({ success: true, data }) }
}));

const origin = "http://localhost:3100";
const key = "013d1584-a583-742b-b570-f0bc7f323ef4";
const request = (source = origin, token = key, body = "{}") => new Request(origin + "/api/products/categories", {
  method: "POST", body, headers: { origin: source, "content-type": "application/json", "idempotency-key": token }
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.getCurrentPrincipal.mockResolvedValue({ role: "ADMIN", userId: "internal" });
});

it("admits only an authenticated administrator with a same-origin bounded request and idempotency key", async () => {
  mocks.getCurrentPrincipal.mockResolvedValueOnce(null).mockResolvedValueOnce({ role: "OPERATOR" });
  expect((await POST(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(403);
  expect((await POST(request("https://other.example"))).status).toBe(403);
  expect((await POST(request(origin, ""))).status).toBe(400);
  expect((await POST(request(origin, key, " ".repeat(32769)))).status).toBe(413);
  expect(mocks.saveCategoryChange).not.toHaveBeenCalled();
});

it("requests fresh authentication and checks it again under the write lock", async () => {
  mocks.assertRecentStrongAuth.mockRejectedValueOnce(new AppError("RECENT_AUTH_REQUIRED", "Expired"));
  expect((await POST(request())).status).toBe(428);
  expect(mocks.saveCategoryChange).not.toHaveBeenCalled();
  mocks.saveCategoryChange.mockImplementation(async (_db, _actor, _key, _change, verify) => {
    await verify("transaction");
    return { status: 200, body: { changed: 1 } };
  });
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(mocks.saveCategoryChange).toHaveBeenCalledWith("database", { userId: "internal" }, key, {}, expect.any(Function));
  expect(mocks.assertRecentStrongAuth).toHaveBeenLastCalledWith("transaction", expect.objectContaining({ userId: "internal" }));
});
