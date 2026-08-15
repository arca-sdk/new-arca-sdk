import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const environmentValidator = v.union(
  v.literal("production"),
  v.literal("homologacion"),
);

/**
 * Certificate / private key ciphertext. The plaintext PEM never reaches Convex:
 * the TanStack Start server encrypts with AES-256-GCM before writing and
 * decrypts after reading (see src/server/crypto.ts), so a leaked database row
 * is useless without the server's CONFIG_ENCRYPTION_KEY.
 */
export const encryptedValidator = v.object({
  /** base64 */
  ciphertext: v.string(),
  /** base64, 12 bytes */
  iv: v.string(),
  /** base64, 16 bytes */
  authTag: v.string(),
});

/** A line of the ticket as invoiced, denormalized so history survives catalog edits. */
export const invoiceItemValidator = v.object({
  barcode: v.string(),
  name: v.string(),
  unitPriceCents: v.number(),
  quantity: v.number(),
});

export default defineSchema({
  /**
   * One row per user (the Clerk subject) with the ARCA credentials + emission
   * settings.
   */
  arcaConfig: defineTable({
    userId: v.string(),
    cuit: v.number(),
    environment: environmentValidator,
    pointOfSale: v.number(),
    certificatePem: encryptedValidator,
    privateKeyPem: encryptedValidator,
    privateKeyPassphrase: v.optional(encryptedValidator),
  }).index("by_user", ["userId"]),

  /** Cached WSAA login tickets (roughly 12h lifetime each). */
  wsaaTickets: defineTable({
    userId: v.string(),
    environment: environmentValidator,
    service: v.string(),
    certificateFingerprint: v.string(),
    token: v.string(),
    sign: v.string(),
    generationTime: v.string(),
    expirationTime: v.string(),
  }).index("by_key", [
    "userId",
    "environment",
    "service",
    "certificateFingerprint",
  ]),

  /**
   * Per-user product catalog; the barcode is unique within a user's catalog
   * (enforced by products.upsertProduct through the by_user_barcode index).
   * Prices are integer cents of ARS so cart math stays exact.
   */
  products: defineTable({
    userId: v.string(),
    barcode: v.string(),
    name: v.string(),
    unitPriceCents: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_barcode", ["userId", "barcode"]),

  /** Every FECAESolicitar attempt, approved or rejected. */
  invoices: defineTable({
    userId: v.string(),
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
    /** The ticket lines behind the total (WSFE itself only sees the sum). */
    items: v.optional(v.array(invoiceItemValidator)),
    observations: v.optional(
      v.array(v.object({ code: v.number(), msg: v.string() })),
    ),
    errors: v.optional(
      v.array(v.object({ code: v.number(), msg: v.string() })),
    ),
  }).index("by_user_createdAt", ["userId", "createdAt"]),
});
