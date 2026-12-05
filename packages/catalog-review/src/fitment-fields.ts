import { z } from "zod";

const tireSize = z.string().trim().regex(/^\d{1,3}(?:\.\d{1,2})?(?:[x-]\d{1,3}(?:\.\d{1,2})?){1,2}$/);

export const factsInput = z
  .object({
    engine: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9.-]{0,31}$/)
      .nullable(),
    tire: z
      .string()
      .trim()
      .regex(/^(?:\d{1,3}(?:\.\d{1,2})?(?:[x-]\d{1,3}(?:\.\d{1,2})?){1,2}|რკინის ბორბლები)$/)
      .nullable(),
    frontTire: tireSize.nullable().optional(),
    rearTire: tireSize.nullable().optional(),
    wheelType: z.literal("რკინის ბორბლები").nullable().optional(),
    axle: z.enum(["წვრილი", "მსხვილი"]).nullable(),
    targets: z.array(z.string().uuid()).max(512),
  })
  .strict();
export type FitFacts = z.infer<typeof factsInput>;
export const fitFields = ["engine", "tire", "frontTire", "rearTire", "wheelType", "axle"] as const;
export type FitField = typeof fitFields[number];
export const emptyFacts = (): FitFacts => ({ engine: null, tire: null, axle: null, targets: [] });
export const decisionInput = z
  .object({
    sku: z.string().uuid(),
    version: z.number().int().min(0),
    state: z.enum(["confirmed", "partial", "deferred", "unneeded", "outside"]),
    facts: factsInput,
    reviewNote: z.string().trim().max(500).optional(),
  })
  .strict();
export const fitmentBatch = z.array(decisionInput).min(1).max(512);
export type FitDecision = z.infer<typeof decisionInput>;
export interface FitRow {
  sku: string;
  external: string;
  code: string;
  name: string;
  kind: "model" | "part";
  type: string;
  fields: FitField[];
  optionalEngine: boolean;
  group: "auto" | "fill" | "unneeded" | "outside";
  note: string;
  reviewNote?: string;
  facts: FitFacts;
  suggestedTargets: string[];
  state: FitDecision["state"] | "pending";
  version: number;
}
