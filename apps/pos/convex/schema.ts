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

/**
 * The issuer's condition before IVA: it decides which invoice classes can be
 * emitted (Monotributo → C; Responsable Inscripto / sociedad → B and, on
 * request, A).
 */
export const issuerIvaConditionValidator = v.union(
  v.literal("monotributo"),
  v.literal("responsable_inscripto"),
);

/**
 * A product-level discount: a percentage off (integer 1–99), a lower sale
 * price per unit, or an NxM promo ("lleva N, paga M": 2x1 is buy 2 / pay 1,
 * 3x2 is buy 3 / pay 2; leftover units pay full price).
 */
export const productDiscountValidator = v.union(
  v.object({ kind: v.literal("percent"), percent: v.number() }),
  v.object({ kind: v.literal("price"), salePriceCents: v.number() }),
  v.object({ kind: v.literal("nForM"), buy: v.number(), pay: v.number() }),
);

/** A line of the ticket as invoiced, denormalized so history survives catalog edits. */
export const invoiceItemValidator = v.object({
  barcode: v.string(),
  name: v.string(),
  unitPriceCents: v.number(),
  quantity: v.number(),
  /** AlicIva Id (5 = 21%, …); absent on rows recorded before A/B support. */
  ivaRateId: v.optional(v.number()),
  /** The product discount in force when invoiced; absent → none. */
  discount: v.optional(productDiscountValidator),
  /** Whether the ticket's global discount reached this line; absent → yes. */
  globalDiscountApplies: v.optional(v.boolean()),
  /**
   * What the line actually charged after every discount; absent on rows
   * recorded before discounts existed (then it equals unitPrice × quantity).
   */
  totalCents: v.optional(v.number()),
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
    /** Absent on rows saved before invoice classes existed → monotributo. */
    issuerIvaCondition: v.optional(issuerIvaConditionValidator),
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
    /** AlicIva Id (5 = 21%, 4 = 10,5%, …); absent → 21%. Only used for A/B. */
    ivaRateId: v.optional(v.number()),
    /** Product-level discount; absent → sells at list price. */
    discount: v.optional(productDiscountValidator),
    /**
     * Whether a whole-ticket discount (e.g. cash payment) stacks on top of
     * this product's own discount. Only stored when opted out (false).
     */
    globalDiscountApplies: v.optional(v.boolean()),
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
    /** ImpNeto / ImpIVA as sent to WSFE; absent for Factura C rows. */
    netAmount: v.optional(v.number()),
    ivaAmount: v.optional(v.number()),
    /** Receiver identification (Factura A, or B above the RG 4444 threshold). */
    receptorDocTipo: v.optional(v.number()),
    receptorDocNro: v.optional(v.number()),
    receptorCondicionIVAId: v.optional(v.number()),
    /** Whole-ticket percentage discount (integer 1–99); absent → none. */
    globalDiscountPercent: v.optional(v.number()),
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
