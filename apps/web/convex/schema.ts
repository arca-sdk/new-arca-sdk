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


/** Where an app-initiated terminal charge stands (see @arca-sdk/payments). */
export const terminalPaymentStatusValidator = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("failed"),
  v.literal("canceled"),
  v.literal("expired"),
  v.literal("action_required"),
  v.literal("refunded"),
);

/** How the customer paid, as the terminal vendor reported it. */
export const paymentInfoValidator = v.object({
  provider: v.literal("mercadopago_point"),
  /** The vendor's order id (Mercado Pago: ORD…), for reconciliation. */
  orderId: v.string(),
  /** Brand / wallet id as the vendor names it (visa, debmaster, account_money…). */
  methodId: v.optional(v.string()),
  /** credit_card, debit_card, account_money, qr… */
  methodType: v.optional(v.string()),
  installments: v.optional(v.number()),
  /** Acquirer authorization code. */
  authorizationCode: v.optional(v.string()),
  lastFourDigits: v.optional(v.string()),
});

export const invoiceClassValidator = v.union(
  v.literal("A"),
  v.literal("ALEY"),
  v.literal("B"),
  v.literal("C"),
);

/**
 * The factura a terminal charge will become, frozen when the charge is sent,
 * so the emission (which may run later, from another tab) invoices exactly
 * what was charged.
 */
export const terminalInvoiceRequestValidator = v.object({
  amountCents: v.number(),
  invoiceClass: invoiceClassValidator,
  receptorCuit: v.optional(v.string()),
  receptorCondicionIVAId: v.optional(v.number()),
  receptorDoc: v.optional(v.string()),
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
     * Client-generated idempotency key of the createInvoice call (one per
     * form submission). A retry after a lost response finds the approved
     * factura it already got instead of asking ARCA for another; absent on
     * rows recorded before the key existed and on notas de crédito.
     */
    operationId: v.optional(v.string()),
    /** How the customer paid, when an integrated terminal charged the amount. */
    payment: v.optional(paymentInfoValidator),
  })
    .index("by_user_createdAt", ["userId", "createdAt"])
    .index("by_user_annuls", ["userId", "annulsId"])
    /** One voucher by its number (see isVoucherRecordedElsewhere). */
    .index("by_user_voucher", ["userId", "voucherType", "voucherNumber"])
    .index("by_user_operation", ["userId", "operationId"]),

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
    /** The voucher FECAESolicitar was last asked for under this claim. */
    attempt: v.optional(
      v.object({
        pointOfSale: v.number(),
        voucherType: v.number(),
        voucherNumber: v.number(),
      }),
    ),
    /** The invoices row of the recorded outcome (approved or rejected). */
    invoiceId: v.optional(v.id("invoices")),
  }).index("by_user_operation", ["userId", "operationId"]),

  /**
   * Sales recorded without an ARCA invoice (e.g. while WSFE is down). They
   * only get a non-fiscal ticket; nothing here is ever sent to ARCA.
   */
  sales: defineTable({
    userId: v.string(),
    createdAt: v.number(),
    /** Final amount in integer ARS cents. */
    totalCents: v.number(),
    /**
     * Client-generated idempotency key of the createSale call; a retry after
     * a lost response gets this row back instead of recording a second sale.
     * Absent on rows recorded before the key existed.
     */
    operationId: v.optional(v.string()),
  })
    .index("by_user_createdAt", ["userId", "createdAt"])
    .index("by_user_operation", ["userId", "operationId"]),

  /**
   * One row per user with the Mercado Pago credentials the register uses to
   * drive a Point terminal. The access token is ciphertext (same scheme as
   * the ARCA key material); only the Start server can use it.
   */
  mercadoPagoConfig: defineTable({
    userId: v.string(),
    accessToken: encryptedValidator,
    /** The terminal the register sends charges to ("<type>__<serial>"). */
    terminalId: v.optional(v.string()),
    /** Whether the terminal prints its own voucher too; absent → no. */
    printOnTerminal: v.optional(v.boolean()),
  }).index("by_user", ["userId"]),

  /**
   * Every charge the register pushed to a payment terminal. The row is what
   * the browser follows live: the webhook (convex/http.ts) and the server's
   * polls both land here, and once the charge is approved the factura is
   * emitted from the frozen `request` under the same `operationId` claim as
   * a manual emission, so it can never be issued twice.
   */
  terminalPayments: defineTable({
    userId: v.string(),
    /** Our id for the charge; sent to the vendor as its external reference. */
    reference: v.string(),
    /** Idempotency key of the factura this charge turns into. */
    operationId: v.string(),
    provider: v.literal("mercadopago_point"),
    /**
     * The vendor's order id. Absent while the order is being created: the row
     * is written first so a charge can never exist without the row that
     * follows it, and a retry finishes the creation under the same reference.
     */
    orderId: v.optional(v.string()),
    terminalId: v.string(),
    amountCents: v.number(),
    status: terminalPaymentStatusValidator,
    /** Vendor detail behind the status (accredited, cc_rejected_…). */
    statusDetail: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    /** When the vendor stops accepting the payment. */
    expiresAt: v.number(),
    request: terminalInvoiceRequestValidator,
    payment: v.optional(paymentInfoValidator),
    /** The invoices row emitted for this charge (approved or rejected). */
    invoiceId: v.optional(v.id("invoices")),
    invoiceStatus: v.optional(
      v.union(v.literal("approved"), v.literal("rejected")),
    ),
    /** Why the emission could not run (WSFE down…); cleared on retry. */
    invoiceError: v.optional(v.string()),
    /** Set when the cashier hid the charge from the unfinished list. */
    dismissedAt: v.optional(v.number()),
  })
    .index("by_user_reference", ["userId", "reference"])
    .index("by_user_operation", ["userId", "operationId"])
    .index("by_order", ["orderId"])
    .index("by_user_createdAt", ["userId", "createdAt"]),
});
