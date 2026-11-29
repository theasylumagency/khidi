import { expect, it } from "vitest";
import { GET, POST } from "./route.ts";

const path = "/api/v1/storefront/pairing";
const token = "sf_" + "1".repeat(12) + "_" + "a".repeat(48);
it("keeps pairing on the service host, rejects browser origins and checks both kinds of credentials", async () => {
  const host = process.env.KHIDI_API_HOST ?? "api.localhost:3100";
  const url = "https://" + host + path;
  expect((await GET(new Request("https://admin.example" + path))).status).toBe(404);
  expect((await GET(new Request(url, { headers: { origin: "https://other.example" } }))).status).toBe(403);
  expect((await GET(new Request(url))).status).toBe(401);
  expect((await GET(new Request(url, { headers: { authorization: "Bearer " + token } }))).status).toBe(401);
  const res = await POST(new Request(url, { method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({ code: "0000-0000-0000-0000-0000-0000", manifest: { version: 1, name: "Example",
      domain: "sample.example", mediaBaseUrl: "https://sample.example/media", seller: { name: "Example", taxId: "123456789" } } })
  }));
  expect(res.status).toBe(401);
  expect(res.headers.get("cache-control")).toBe("no-store");
});
