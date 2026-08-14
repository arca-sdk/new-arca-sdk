import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const environmentValidator = v.union(
  v.literal("production"),
  v.literal("homologacion"),
);

export default defineSchema({
  /** Singleton row with the ARCA credentials + emission settings. */
  arcaConfig: defineTable({
    cuit: v.number(),
    environment: environmentValidator,
    pointOfSale: v.number(),
    certificatePem: v.string(),
    privateKeyPem: v.string(),
    privateKeyPassphrase: v.optional(v.string()),
  }),

  /** Cached WSAA login tickets (roughly 12h lifetime each). */
  wsaaTickets: defineTable({
    environment: environmentValidator,
    service: v.string(),
    certificateFingerprint: v.string(),
    token: v.string(),
    sign: v.string(),
    generationTime: v.string(),
    expirationTime: v.string(),
  }).index("by_key", ["environment", "service", "certificateFingerprint"]),

  /** Every FECAESolicitar attempt, approved or rejected. */
  invoices: defineTable({
    createdAt: v.number(),
    environment: environmentValidator,
    cuit: v.number(),
    pointOfSale: v.number(),
    voucherType: v.number(),
    voucherNumber: v.number(),
    amount: v.number(),
    currency: v.string(),
    status: v.union(v.literal("approved"), v.literal("rejected")),
    cae: v.optional(v.string()),
    caeExpiration: v.optional(v.string()),
    observations: v.optional(
      v.array(v.object({ code: v.number(), msg: v.string() })),
    ),
    errors: v.optional(
      v.array(v.object({ code: v.number(), msg: v.string() })),
    ),
  }).index("by_createdAt", ["createdAt"]),
});
