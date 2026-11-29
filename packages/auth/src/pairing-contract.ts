import { z } from "zod";

const hostname = z.string().trim().toLowerCase().max(253).regex(
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/
);
export const pairingManifestSchema = z.object({
  version: z.literal(1),
  name: z.string().trim().min(2).max(120),
  domain: hostname,
  mediaBaseUrl: z.string().max(2048).url(),
  seller: z.object({
    name: z.string().trim().min(2).max(200),
    taxId: z.string().trim().min(5).max(32)
  }).strict()
}).strict().superRefine((m, ctx) => {
  let url: URL;
  try { url = new URL(m.mediaBaseUrl); } catch { return; }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    ctx.addIssue({ code: "custom", path: ["mediaBaseUrl"], message: "Expected an HTTPS media base URL." });
  }
});
export type PairingManifest = z.infer<typeof pairingManifestSchema>;
export const claimSchema = z.object({
  code: z.string().regex(/^[A-F0-9]{4}(?:-[A-F0-9]{4}){5}$/),
  manifest: pairingManifestSchema
}).strict();
export const pairingCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("INVITE"), targetStorefrontId: z.string().uuid().optional() }).strict(),
  z.object({ action: z.literal("APPROVE"), id: z.string().uuid(), pricesIncludeVat: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("REJECT"), id: z.string().uuid() }).strict()
]);
