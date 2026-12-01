import { createHash } from "node:crypto";
import { z } from "zod";

const profile = z.object({
  endpoint: z.string().url(),
  token: z.string().trim().min(1).regex(/^[!-~]+$/)
}).strict();
export type AccountingConnection = { entityId: string; endpoint: string; token: string; destination: string };

/** Server configuration is the connection. Availability probes never select the operating mode. */
export function accountingConnections(raw = process.env.KHIDI_ACCOUNTING_CONNECTIONS): Map<string, AccountingConnection> {
  const connections = new Map<string, AccountingConnection>();
  if (raw === undefined) return connections;
  try {
    const profiles = z.record(z.string().uuid(), profile).parse(JSON.parse(raw));
    for (const [id, value] of Object.entries(profiles)) {
      const url = new URL(value.endpoint);
      const entityId = id.toLowerCase();
      if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search || connections.has(entityId))
        throw new Error();
      const endpoint = url.href;
      const destination = createHash("sha256").update(endpoint).digest("hex");
      connections.set(entityId, { entityId, endpoint, token: value.token, destination });
    }
    return connections;
  } catch {
    // Do not include configuration or credentials in logs/errors.
    throw new Error("Invalid KHIDI_ACCOUNTING_CONNECTIONS configuration.");
  }
}
