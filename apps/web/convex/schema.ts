import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const environmentValidator = v.union(
  v.literal("production"),
  v.literal("homologacion"),
);

/** The issuer's condition before IVA; decides which invoice classes it emits. */
export const issuerIvaConditionValidator = v.union(
  v.literal("monotributo"),
  v.literal("responsable_inscripto"),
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
 * A factura a ticket was recorded waiting on (see sales.pendingInvoice):
 * the class and receiver as the user entered them, and the claim the
 * emission ran under.
 */
export const pendingInvoiceValidator = v.object({
  /** The key of the invoiceOperations claim the emission ran under. */
  operationId: v.string(),
  invoiceClass: v.union(
    v.literal("A"),
    v.literal("ALEY"),
    v.literal("B"),
    v.literal("C"),
  ),
  /** The receiver as the user entered it (see resolveReceptor). */
  receptorCuit: v.optional(v.string()),
  receptorCondicionIVAId: v.optional(v.number()),
  receptorDoc: v.optional(v.string()),
});

/** Tickets and money in one slot of a rollup (an hour of the day). */
const slotValidator = v.object({ tickets: v.number(), cents: v.number() });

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
    /**
     * RG 1575/5477: ARCA authorized Factura A only under the retention regime,
     * so class-A tickets print "OPERACION SUJETA A RETENCION". Manual because
     * no web service exposes this status. Absent → false.
     */
    facturaALeyenda: v.optional(v.boolean()),
    certificatePem: encryptedValidator,
    privateKeyPem: encryptedValidator,
    privateKeyPassphrase: v.optional(encryptedValidator),
    /** Emitter data printed on the thermal ticket header. */
    businessName: v.optional(v.string()),
    businessAddress: v.optional(v.string()),
    grossIncome: v.optional(v.string()),
    activityStart: v.optional(v.string()),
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
    /** ImpNeto in pesos; only set for A/B (C has no IVA breakdown). */
    netAmount: v.optional(v.number()),
    /** ImpIVA in pesos; only set for A/B. */
    ivaAmount: v.optional(v.number()),
    /** DocTipo of the identified receptor; absent = 99 (sin identificar). */
    receptorDocTipo: v.optional(v.number()),
    /** DocNro of the identified receptor; absent = 0. */
    receptorDocNro: v.optional(v.number()),
    /** CondicionIVAReceptorId as sent to WSFE; absent = 5 (consumidor final). */
    receptorCondicionIVAId: v.optional(v.number()),
    observations: v.optional(
      v.array(v.object({ code: v.number(), msg: v.string() })),
    ),
    errors: v.optional(
      v.array(v.object({ code: v.number(), msg: v.string() })),
    ),
    /** Notas de crédito: the invoice this row annuls (CbtesAsoc reference). */
    annulsId: v.optional(v.id("invoices")),
    /**
     * Facturas issued for a ticket first recorded without one (see
     * sales.invoiceId): that sale. Absent on every other row.
     */
    saleId: v.optional(v.id("sales")),
    /**
     * Client-generated idempotency key of the createInvoice call (one per
     * form submission). A retry after a lost response finds the approved
     * factura it already got instead of asking ARCA for another; absent on
     * rows recorded before the key existed and on notas de crédito.
     */
    operationId: v.optional(v.string()),
    /**
     * When the row was folded into the sales rollups (ms since epoch): set
     * on insert by recordInvoice, and by the backfill for rows recorded
     * before the rollups existed. Absent → not counted yet, which is what
     * the backfill looks for, so running it again never double-counts.
     */
    rolledUpAt: v.optional(v.number()),
  })
    .index("by_user_createdAt", ["userId", "createdAt"])
    .index("by_user_annuls", ["userId", "annulsId"])
    /** One voucher by its number (see isVoucherRecordedElsewhere). */
    .index("by_user_voucher", ["userId", "voucherType", "voucherNumber"])
    .index("by_user_operation", ["userId", "operationId"])
    /** The backfill's queue: rows without the stamp, across users. */
    .index("by_rolledUpAt", ["rolledUpAt"]),

  /**
   * One row per createInvoice operation id, claimed atomically BEFORE the
   * WSFE call. FECAESolicitar happens outside any Convex transaction, so
   * this row is what makes the idempotency race-free: a second request for a
   * "pending" claim is refused instead of asking ARCA again, and if the
   * invoice row can't be persisted after approval the claim stays pending,
   * blocking retries rather than double-authorizing. It also remembers the
   * voucher that was requested, so an attempt whose answer got lost is
   * reconciled with ARCA (FECompConsultar) instead of emitted twice.
   */
  invoiceOperations: defineTable({
    userId: v.string(),
    operationId: v.string(),
    /**
     * "pending" from the claim until recordInvoice persists the outcome;
     * "ambiguous" when the request ended without learning whether ARCA
     * authorized `attempt` (the retry looks it up before emitting again).
     */
    status: v.union(
      v.literal("pending"),
      v.literal("ambiguous"),
      v.literal("recorded"),
    ),
    claimedAt: v.number(),
    /**
     * The voucher FECAESolicitar was last asked for under this claim, and
     * the issuer it was asked as: numbers restart per CUIT and environment,
     * so the voucher can only be looked up under the same ones (see
     * claimOperation). Absent on attempts noted before they were kept.
     */
    attempt: v.optional(
      v.object({
        pointOfSale: v.number(),
        voucherType: v.number(),
        voucherNumber: v.number(),
        environment: v.optional(environmentValidator),
        cuit: v.optional(v.number()),
      }),
    ),
    /** The invoices row of the recorded outcome (approved or rejected). */
    invoiceId: v.optional(v.id("invoices")),
  })
    .index("by_user_operation", ["userId", "operationId"])
    .index("by_status_claimedAt", ["status", "claimedAt"]),

  /**
   * Sales recorded without an ARCA invoice: the user chose the ticket, or
   * the factura's emission ended without ARCA's answer (see
   * pendingInvoice). They get a non-fiscal ticket, and may get their
   * factura afterwards (see invoiceId).
   */
  sales: defineTable({
    userId: v.string(),
    createdAt: v.number(),
    /** Final amount in integer ARS cents. */
    totalCents: v.number(),
    /**
     * The approved factura later issued for this sale (the user pressed the
     * ticket by mistake, the customer asked for it afterwards, ARCA was
     * down). From then on the factura is the ticket: the sale leaves the
     * lists and the rollups, and the factura takes its place.
     */
    invoiceId: v.optional(v.id("invoices")),
    /**
     * Set when the sale was recorded because a factura's emission ended
     * without ARCA's answer (lost, or ARCA unreachable), or while a factura
     * is being asked for it: what is being emitted, so the retry repeats
     * exactly that request under the same operation claim, which knows the
     * voucher to look up at ARCA first if one was requested (see
     * invoiceOperations.attempt). Cleared once ARCA's answer is recorded,
     * whichever it is.
     */
    pendingInvoice: v.optional(pendingInvoiceValidator),
    /**
     * Client-generated idempotency key of the createSale call; a retry after
     * a lost response gets this row back instead of recording a second sale.
     * Absent on rows recorded before the key existed.
     */
    operationId: v.optional(v.string()),
    /** When the row was folded into the sales rollups (see invoices.rolledUpAt). */
    rolledUpAt: v.optional(v.number()),
    /**
     * The timezone offset the sale was counted in, so the factura issued
     * for it later takes it out of the same day and hour. Absent on rows
     * counted before it was kept.
     */
    rolledUpUtcOffsetMinutes: v.optional(v.number()),
  })
    .index("by_user_createdAt", ["userId", "createdAt"])
    .index("by_user_operation", ["userId", "operationId"])
    .index("by_rolledUpAt", ["rolledUpAt"]),

  /**
   * Sales rollup, one row per user and day, kept in the same transaction
   * that records each factura, nota de crédito or sale (see
   * convex/analytics.ts). The reports page reads a date range of these
   * instead of the tickets themselves, which a Convex query could not scan
   * past a few busy days. Every field is a signed running total, so a nota
   * de crédito is the same write with the opposite sign.
   */
  dailyTotals: defineTable({
    userId: v.string(),
    /** `YYYY-MM-DD` in the browser's timezone, not the server's. */
    day: v.string(),
    tickets: v.number(),
    /** What customers paid, in integer cents: invoiced + non-invoiced. */
    revenueCents: v.number(),
    /** The part of revenueCents behind approved ARCA invoices, net of notas de crédito. */
    invoicedCents: v.number(),
    /** The part of revenueCents behind sales without an invoice. */
    salesCents: v.number(),
    /** 24 slots, one per hour of the day. */
    hours: v.array(slotValidator),
  }).index("by_user_day", ["userId", "day"]),
});
