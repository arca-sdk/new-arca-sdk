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

/**
 * Why a stock movement happened: the opening count ("initial"), units received
 * or removed by hand ("received"), an approved invoice ("sale"), or an
 * explicit set-to-counted-total after a recount ("correction").
 */
export const stockMovementReasonValidator = v.union(
  v.literal("initial"),
  v.literal("received"),
  v.literal("sale"),
  v.literal("correction"),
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
 * The factura a terminal charge will become, frozen when the charge is sent:
 * the lines are already priced from the catalog, so the emission (which may
 * run minutes later, from another tab) invoices exactly what was charged.
 */
export const terminalInvoiceRequestValidator = v.object({
  lines: v.array(invoiceItemValidator),
  invoiceClass: invoiceClassValidator,
  globalDiscountPercent: v.optional(v.number()),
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
    /** Emitter data printed on the thermal ticket header, all optional. */
    businessName: v.optional(v.string()),
    businessAddress: v.optional(v.string()),
    grossIncome: v.optional(v.string()),
    activityStart: v.optional(v.string()),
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
    /**
     * Net weight in whole grams; absent → not by weight. Only informative:
     * labels print it with the derived price per kilo.
     */
    weightGrams: v.optional(v.number()),
    /** Product-level discount; absent → sells at list price. */
    discount: v.optional(productDiscountValidator),
    /**
     * Whether a whole-ticket discount (e.g. cash payment) stacks on top of
     * this product's own discount. Only stored when opted out (false).
     */
    globalDiscountApplies: v.optional(v.boolean()),
    /**
     * Units on hand; absent → stock is not tracked for this product. Approved
     * invoices and non-invoiced sales subtract the sold quantity, so an
     * oversell shows up as a negative count instead of blocking the sale.
     * Every change also appends a stockMovements row in the same mutation.
     */
    stockQuantity: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_user_barcode", ["userId", "barcode"]),

  /**
   * Audit trail of every stockQuantity change, appended in the same mutation
   * that patches the product so the counter and its history can't diverge.
   * Ordered by _creationTime; the counter on the product stays the fast
   * source of truth for display.
   */
  stockMovements: defineTable({
    userId: v.string(),
    productId: v.id("products"),
    /** Signed units applied to stockQuantity; corrections store counted − previous. */
    delta: v.number(),
    reason: stockMovementReasonValidator,
    /** The approved invoice behind a "sale" row (when it was invoiced). */
    invoiceId: v.optional(v.id("invoices")),
    /** The non-invoiced sale behind a "sale" row (when it was not). */
    saleId: v.optional(v.id("sales")),
  }).index("by_product", ["productId"]),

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
    /**
     * Client-generated idempotency key of the createInvoice call (one per
     * cart). A retry after a lost response finds the approved factura it
     * already got instead of asking ARCA for another; absent on rows
     * recorded before the key existed.
     */
    operationId: v.optional(v.string()),
    /** How the customer paid, when an integrated terminal charged the ticket. */
    payment: v.optional(paymentInfoValidator),
  })
    .index("by_user_createdAt", ["userId", "createdAt"])
    .index("by_user_operation", ["userId", "operationId"]),

  /**
   * One row per createInvoice operation id, claimed atomically BEFORE the
   * WSFE call. FECAESolicitar happens outside any Convex transaction, so
   * this row is what makes the idempotency race-free: a second request for a
   * "pending" claim is refused instead of asking ARCA again, and if the
   * invoice row can't be persisted after approval the claim stays pending,
   * blocking retries rather than double-authorizing.
   */
  invoiceOperations: defineTable({
    userId: v.string(),
    operationId: v.string(),
    /** "pending" from the claim until recordInvoice persists the outcome. */
    status: v.union(v.literal("pending"), v.literal("recorded")),
    claimedAt: v.number(),
    /** The invoices row of the recorded outcome (approved or rejected). */
    invoiceId: v.optional(v.id("invoices")),
  }).index("by_user_operation", ["userId", "operationId"]),

  /**
   * Sales recorded without an ARCA invoice (e.g. while WSFE is down). They
   * only get a non-fiscal ticket; nothing here is ever sent to ARCA. Like an
   * approved invoice, a sale consumes stock.
   */
  sales: defineTable({
    userId: v.string(),
    createdAt: v.number(),
    /** Final amount in integer ARS cents. */
    totalCents: v.number(),
    /** Whole-ticket percentage discount (integer 1–99); absent → none. */
    globalDiscountPercent: v.optional(v.number()),
    items: v.array(invoiceItemValidator),
    /**
     * Client-generated idempotency key (one per cart). A retry after a lost
     * response finds the sale it already recorded instead of inserting a
     * second one; absent only on rows recorded before the key existed.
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
