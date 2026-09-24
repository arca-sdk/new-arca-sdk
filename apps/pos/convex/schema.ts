import { PAYMENT_METHODS } from "@arca-sdk/core/invoice";
import { TERMINAL_PAYMENT_STATUSES } from "@arca-sdk/payments/lib/terminal-payment";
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
 * A discount rule: a percentage off (integer 1–99), a lower sale price per
 * unit, an NxM promo ("lleva N, paga M": 2x1 is buy 2 / pay 1, 3x2 is buy 3
 * / pay 2; leftover units pay full price) or a pack price ("2 x $16.000":
 * every full group of `units` is charged `packPriceCents`; leftover units
 * pay full price). The rule of a promotion; also found on products written
 * before promotions existed (see `products.discount`). Mirrors
 * `ProductDiscount` in @arca-sdk/core/invoice.
 */
export const productDiscountValidator = v.union(
  v.object({ kind: v.literal("percent"), percent: v.number() }),
  v.object({ kind: v.literal("price"), salePriceCents: v.number() }),
  v.object({ kind: v.literal("nForM"), buy: v.number(), pay: v.number() }),
  v.object({
    kind: v.literal("pack"),
    units: v.number(),
    packPriceCents: v.number(),
  }),
);

/**
 * Legacy: what a promotion applied to before a product pointed at its
 * promotion — every product with a tag, or the one product with the
 * barcode. Still on rows written before the change, until
 * promotions.migrateLegacyPromotions moves the membership onto the
 * products and clears it.
 */
export const legacyPromotionTargetValidator = v.union(
  v.object({ kind: v.literal("tag"), tag: v.string() }),
  v.object({ kind: v.literal("product"), barcode: v.string() }),
);

/**
 * What a pack holds, in whole base units: grams, millilitres or units
 * (1,5 kg → 1500 g). Only informative: the catalog and the shelf labels show
 * it with the derived price per kilo, litre or unit.
 */
export const netContentValidator = v.object({
  quantity: v.number(),
  unit: v.union(v.literal("g"), v.literal("ml"), v.literal("u")),
});

/**
 * Why a stock movement happened: the opening count ("initial", also when a
 * removed product comes back to the catalog), units received
 * or removed by hand ("received"), an approved invoice or a non-invoiced
 * sale ("sale"), units a customer brought back and the shop put back on the
 * shelf ("return"), or an explicit set-to-counted-total after a recount
 * ("correction").
 */
export const stockMovementReasonValidator = v.union(
  v.literal("initial"),
  v.literal("received"),
  v.literal("sale"),
  v.literal("return"),
  v.literal("correction"),
);

/**
 * A scale label layout (see src/lib/barcodes.ts): 12 characters of fixed
 * digits and P / I / C fields, plus the decimals the scale prints in the
 * amount and quantity fields.
 */
export const scaleTemplateValidator = v.object({
  template: v.string(),
  amountDecimals: v.number(),
  quantityDecimals: v.number(),
  /**
   * Digits the catalog key starts with when they differ from the layout's
   * header: set when the layout replaced an older one whose labels still
   * circulate, so both resolve to the same articles.
   */
  catalogPrefix: v.optional(v.string()),
});

/**
 * A department key (see src/lib/departments.ts): letters typed before a
 * price in the scan field add a line with this description, e.g. `a1500`.
 */
export const departmentValidator = v.object({
  /** Lowercase letters, 1 to 3. */
  key: v.string(),
  name: v.string(),
  /** AlicIva Id when it differs from the default rate. */
  ivaRateId: v.optional(v.number()),
});

/**
 * How a ticket was paid, one of PAYMENT_METHODS (@arca-sdk/core/invoice),
 * derived from that list so the two can never drift. ARCA never sees it;
 * the reports split the day by it.
 */
export const paymentMethodValidator = v.union(
  ...PAYMENT_METHODS.map((method) => v.literal(method)),
);

/** Tickets and money in one slot of a rollup (an hour, a payment method). */
const slotValidator = v.object({ tickets: v.number(), cents: v.number() });

export const invoiceClassValidator = v.union(
  v.literal("A"),
  v.literal("ALEY"),
  v.literal("B"),
  v.literal("C"),
);

/** The factura a sale is waiting on (see sales.pendingInvoice). */
export const pendingInvoiceValidator = v.object({
  /** The key of the invoiceOperations claim the emission ran under. */
  operationId: v.string(),
  invoiceClass: invoiceClassValidator,
  /** The receiver as the cashier entered it (see resolveReceptor). */
  receptorCuit: v.optional(v.string()),
  receptorCondicionIVAId: v.optional(v.number()),
  receptorDoc: v.optional(v.string()),
});

export const invoiceItemValidator = v.object({
  /** The scanned code; empty for a custom line (see `custom`). */
  barcode: v.string(),
  /**
   * True for an item typed by hand at the register (name and price entered
   * by the cashier, not taken from the catalog). Such a line has no product
   * behind it, so it never touches stock. Absent → a catalog product.
   */
  custom: v.optional(v.boolean()),
  /**
   * For a scale label, the catalog barcode (header + PLU) the line came
   * from, so stock is consumed from the article; absent when `barcode` is
   * the article itself.
   */
  productBarcode: v.optional(v.string()),
  name: v.string(),
  unitPriceCents: v.number(),
  quantity: v.number(),
  /** AlicIva Id (5 = 21%, …); absent on rows recorded before A/B support. */
  ivaRateId: v.optional(v.number()),
  /** The discount in force when invoiced (own or from a promotion); absent → none. */
  discount: v.optional(productDiscountValidator),
  /** The promotion `discount` came from, when it did; informational. */
  promotionId: v.optional(v.string()),
  /** Whether the ticket's global discount reached this line; absent → yes. */
  globalDiscountApplies: v.optional(v.boolean()),
  /**
   * What the line actually charged after every discount; absent on rows
   * recorded before discounts existed (then it equals unitPrice × quantity).
   * On a return (a nota de crédito or a devolución) it is the money given
   * back for these units.
   */
  totalCents: v.optional(v.number()),
  /**
   * On a return, the 0-based index of the line of the returned ticket these
   * units come from, so a ticket returned in several visits never gives
   * back more than it sold (see returnedQuantities in @arca-sdk/core/invoice).
   * Absent on the lines of a sale.
   */
  originalLine: v.optional(v.number()),
});

/** Where an app-initiated terminal charge stands (see @arca-sdk/payments). */
export const terminalPaymentStatusValidator = v.union(
  ...TERMINAL_PAYMENT_STATUSES.map((status) => v.literal(status)),
);

/**
 * How the customer paid, as the terminal vendor reported it. Mirrors
 * `PaymentInfo` in @arca-sdk/payments.
 */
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

/**
 * The factura a terminal charge will become, frozen when the charge is sent:
 * the lines are already priced from the catalog, each with its charged
 * total, so the emission (which may run minutes later, from another tab)
 * invoices exactly what was charged. The class and receiver are the same
 * shape a sale waiting on its factura keeps (see pendingInvoiceValidator).
 */
export const terminalInvoiceRequestValidator = v.object({
  items: v.array(invoiceItemValidator),
  invoiceClass: invoiceClassValidator,
  globalDiscountPercent: v.optional(v.number()),
  receptorCuit: v.optional(v.string()),
  receptorCondicionIVAId: v.optional(v.number()),
  receptorDoc: v.optional(v.string()),
  /**
   * The register's timezone offset when the charge was sent, which decides
   * the rollup day of the factura (see localUtcOffsetMinutes).
   */
  utcOffsetMinutes: v.number(),
});

/**
 * Who owns a row: the Clerk organization of the business. Rows written while
 * every Clerk user was their own business carry `userId` instead, until
 * `migrations:moveUserToOrg` hands them to that user's organization. Both
 * are optional only for that handover: every write sets `orgId`.
 */
const ownerFields = {
  orgId: v.optional(v.string()),
  userId: v.optional(v.string()),
};

export default defineSchema({
  /**
   * One row per business (the Clerk organization) with the ARCA credentials +
   * emission settings.
   */
  arcaConfig: defineTable({
    ...ownerFields,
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
  }).index("by_org", ["orgId"]),

  /** Cached WSAA login tickets (roughly 12h lifetime each). */
  wsaaTickets: defineTable({
    ...ownerFields,
    environment: environmentValidator,
    service: v.string(),
    certificateFingerprint: v.string(),
    token: v.string(),
    sign: v.string(),
    generationTime: v.string(),
    expirationTime: v.string(),
  }).index("by_key", [
    "orgId",
    "environment",
    "service",
    "certificateFingerprint",
  ]),

  /**
   * Per-business product catalog; the barcode is unique within a business's catalog,
   * removed rows included (enforced by every write through the
   * by_org_barcode index).
   * Prices are integer cents of ARS so cart math stays exact.
   */
  products: defineTable({
    ...ownerFields,
    barcode: v.string(),
    name: v.string(),
    unitPriceCents: v.number(),
    /** AlicIva Id (5 = 21%, 4 = 10,5%, …); absent → 21%. Only used for A/B. */
    ivaRateId: v.optional(v.number()),
    /** Net content; absent → the pack size is not known. */
    netContent: v.optional(netContentValidator),
    /**
     * Net weight in whole grams, the field netContent replaced. Rows written
     * before it still carry it and are read as grams (see
     * src/lib/net-content.ts); every save moves the row to netContent.
     */
    weightGrams: v.optional(v.number()),
    /**
     * Legacy: a discount stored on the product from before promotions
     * existed. Still honoured by the register, never written any more;
     * promotions.migrateLegacyPromotions turns it into a promotion of its
     * own, points the product at it and clears it.
     */
    discount: v.optional(productDiscountValidator),
    /** Legacy: the whole-ticket opt-out that went with `discount`. */
    globalDiscountApplies: v.optional(v.boolean()),
    /**
     * The promotion the product belongs to, at most one, so there is never
     * a priority to resolve (see the promotions table). Absent → none. May
     * point at a promotion that was since deleted while its members were
     * being cleared: such a product sells at list price.
     */
    promotionId: v.optional(v.id("promotions")),
    /**
     * Legacy: free-text tags a promotion could target before products
     * pointed at their promotion. Never written any more;
     * promotions.migrateLegacyPromotions turns the first tag with a
     * promotion into `promotionId` and clears them.
     */
    tags: v.optional(v.array(v.string())),
    /**
     * Units on hand; absent → stock is not tracked for this product. Approved
     * invoices and non-invoiced sales subtract the sold quantity, so an
     * oversell shows up as a negative count instead of blocking the sale.
     * Every change also appends a stockMovements row in the same mutation.
     */
    stockQuantity: v.optional(v.number()),
    /**
     * When the product was removed from the catalog (ms since epoch); absent
     * → on sale. Rows are never physically deleted: the stock ledger points
     * at them by id, and keeping the row lets the barcode come back later
     * (see products.createProduct). Every read that serves the register, the
     * catalog page or the labels skips removed rows.
     */
    deletedAt: v.optional(v.number()),
    /**
     * When the product last went through the register (ms since epoch);
     * absent → never sold since this field exists. Set by every approved
     * invoice and non-invoiced sale; the reports use it to list stock that
     * has stopped selling.
     */
    lastSoldAt: v.optional(v.number()),
    /**
     * When the data a shelf label prints (name, price, IVA rate, weight)
     * last changed, or the product was created (ms since epoch). The labels
     * page lists the catalog by it, newest first, and cuts it off at a date
     * or at the last print. Absent on rows written before the field existed:
     * they count as never changed and sort last.
     */
    labelChangedAt: v.optional(v.number()),
    /**
     * Set together with labelChangedAt and cleared by products.markLabelsPrinted
     * once a label with that data was printed: the shelf label is out of
     * date. Only ever stored as true, so the index below holds exactly the
     * pending products. Absent on rows from before the field existed.
     */
    labelPending: v.optional(v.literal(true)),
  })
    .index("by_org", ["orgId"])
    .index("by_org_barcode", ["orgId", "barcode"])
    /**
     * A promotion's members (products with that promotionId); deletedAt
     * last, so the ones on sale are an index range (deletedAt undefined)
     * and a removed member is never even scanned when listing or checking
     * them. Removing the promotion walks the whole prefix instead.
     */
    .index("by_org_promotion", ["orgId", "promotionId", "deletedAt"])
    .index("by_org_lastSoldAt", ["orgId", "lastSoldAt"])
    .index("by_org_label_changed", ["orgId", "labelChangedAt"])
    /** The label queue: pending products, most recently changed first. */
    .index("by_org_label_pending", ["orgId", "labelPending", "labelChangedAt"])
    /** Catalog search by name; a numeric term goes through by_org_barcode instead. */
    .searchIndex("search_name", {
      searchField: "name",
      filterFields: ["orgId"],
    }),

  /**
   * One row per business, bumped by every mutation that changes what the
   * register searches by (names, barcodes, prices). The register subscribes
   * to this one small document and reloads its in-memory search index when
   * it changes, instead of holding the whole catalog in a live subscription.
   */
  catalogVersions: defineTable({
    ...ownerFields,
    version: v.number(),
  }).index("by_org", ["orgId"]),

  /**
   * The only place a discount lives: a rule stored once and applied to
   * every product on sale that points at it (`products.promotionId`). A
   * product belongs to at most one promotion, so the register never has to
   * choose between two. The register pools the units of every line the
   * same promotion priced, so a brand's flavours combine for an NxM or a
   * pack; see `applyPromotions` and `discountedLineTotalsCents` in
   * @arca-sdk/core/invoice.
   */
  promotions: defineTable({
    ...ownerFields,
    name: v.string(),
    discount: productDiscountValidator,
    /**
     * Whether a whole-ticket discount stacks on top of this promotion.
     * Only stored when opted out (false).
     */
    globalDiscountApplies: v.optional(v.boolean()),
    /** Legacy target (see legacyPromotionTargetValidator); absent once migrated. */
    target: v.optional(legacyPromotionTargetValidator),
  })
    .index("by_org", ["orgId"])
    /** Legacy lookups, only used by the migration. */
    .index("by_org_tag", ["orgId", "target.tag"])
    .index("by_org_barcode", ["orgId", "target.barcode"]),

  /** Per-business POS preferences that are not ARCA credentials. */
  posSettings: defineTable({
    ...ownerFields,
    /** Scale label layouts the cash register recognises, first match wins. */
    scaleTemplates: v.array(scaleTemplateValidator),
    /**
     * Department keys for items without a code; absent → the defaults in
     * src/lib/departments.ts (an empty list is a choice and is kept).
     */
    departments: v.optional(v.array(departmentValidator)),
  }).index("by_org", ["orgId"]),

  /**
   * Audit trail of every stockQuantity change, appended in the same mutation
   * that patches the product so the counter and its history can't diverge.
   * Ordered by _creationTime; the counter on the product stays the fast
   * source of truth for display.
   */
  stockMovements: defineTable({
    ...ownerFields,
    productId: v.id("products"),
    /** Signed units applied to stockQuantity; corrections store counted − previous. */
    delta: v.number(),
    reason: stockMovementReasonValidator,
    /**
     * The approved invoice behind a "sale" row (when it was invoiced), or
     * the approved nota de crédito behind a "return" row.
     */
    invoiceId: v.optional(v.id("invoices")),
    /**
     * The non-invoiced sale behind a "sale" row (when it was not), or the
     * devolución behind a "return" row.
     */
    saleId: v.optional(v.id("sales")),
  }).index("by_product", ["productId"]),

  /** Every FECAESolicitar attempt, approved or rejected. */
  invoices: defineTable({
    ...ownerFields,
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
    /** How the customer paid; absent on rows recorded before it was asked. */
    paymentMethod: v.optional(paymentMethodValidator),
    /**
     * What the payment terminal reported about the card or wallet, when an
     * integrated terminal charged the ticket (see terminalPayments); printed
     * under the total. Absent otherwise.
     */
    payment: v.optional(paymentInfoValidator),
    /**
     * The ticket lines behind the total (WSFE itself only sees the sum). On
     * a nota de crédito, the lines given back, each pointing at its line
     * on the annulled invoice (`originalLine`).
     */
    items: v.optional(v.array(invoiceItemValidator)),
    /**
     * Notas de crédito: the invoice this row is issued against (the
     * CbtesAsoc reference). A return may credit only some of its lines; a
     * second NC against the same invoice covers what the first left. Absent
     * on facturas.
     */
    annulsId: v.optional(v.id("invoices")),
    /**
     * Facturas issued for a ticket first recorded without one (see
     * sales.invoiceId): the sale it invoices. The sale already consumed the
     * stock, so this row moves none. Absent otherwise.
     */
    saleId: v.optional(v.id("sales")),
    /**
     * Notas de crédito: whether the returned units went back to stock
     * (false when the goods came back damaged). Absent on facturas.
     */
    restocked: v.optional(v.boolean()),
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
    /**
     * Clerk user id of who rang it up. The row still belongs to the business;
     * this only tells its cashiers apart. Absent before businesses had them.
     */
    createdBy: v.optional(v.string()),
    /**
     * When the row was folded into the sales rollups (ms since epoch): set
     * on insert by recordInvoice, and by the backfill for rows recorded
     * before the rollups existed. Absent → not counted yet, which is what
     * the backfill looks for, so running it again never double-counts.
     */
    rolledUpAt: v.optional(v.number()),
  })
    .index("by_org_createdAt", ["orgId", "createdAt"])
    /** One voucher by its number (see isVoucherRecordedElsewhere). */
    .index("by_org_voucher", ["orgId", "voucherType", "voucherNumber"])
    .index("by_org_operation", ["orgId", "operationId"])
    /** The notas de crédito issued against one invoice. */
    .index("by_org_annuls", ["orgId", "annulsId"])
    /** The backfill's queue: rows without the stamp, across businesses. */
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
    ...ownerFields,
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
  }).index("by_org_operation", ["orgId", "operationId"]),

  /**
   * Sales recorded without an ARCA invoice (e.g. while WSFE is down) and
   * the devoluciones that give some of them back. They only get a
   * non-fiscal ticket; nothing here is ever sent to ARCA. Like an approved
   * invoice, a sale consumes stock; a devolución restores it.
   */
  sales: defineTable({
    ...ownerFields,
    createdAt: v.number(),
    /** Final amount in integer ARS cents; on a devolución, what was refunded. */
    totalCents: v.number(),
    /** Whole-ticket percentage discount (integer 1–99); absent → none. */
    globalDiscountPercent: v.optional(v.number()),
    /**
     * How the customer paid, or on a devolución how the money went back;
     * absent on rows recorded before it was asked.
     */
    paymentMethod: v.optional(paymentMethodValidator),
    /**
     * What the payment terminal reported, when an integrated terminal charged
     * the ticket and ARCA could not answer (see terminalPayments): the
     * factura issued for the sale later prints it. Absent otherwise.
     */
    payment: v.optional(paymentInfoValidator),
    /** The ticket lines; on a devolución, the lines given back (`originalLine`). */
    items: v.array(invoiceItemValidator),
    /**
     * Devoluciones: the sale this row gives back (some of its lines, or
     * all). A sale may be returned in several visits, never past what it
     * sold. Absent on sales.
     */
    returnedSaleId: v.optional(v.id("sales")),
    /** Devoluciones: whether the units went back to stock. Absent on sales. */
    restocked: v.optional(v.boolean()),
    /**
     * The approved factura later issued for this sale (the cashier used the
     * wrong shortcut, the customer asked for it afterwards, ARCA was down).
     * From then on the factura is the ticket: the sale leaves the lists and
     * its returns go through a nota de crédito.
     */
    invoiceId: v.optional(v.id("invoices")),
    /**
     * Set when the sale was recorded because a factura's emission ended
     * without ARCA's answer (lost, or ARCA unreachable): what was being
     * emitted, so the retry repeats exactly that request under the same
     * operation claim, which knows the voucher to look up at ARCA first if
     * one was requested (see invoiceOperations.attempt).
     * Cleared once ARCA's answer is recorded, whichever it is.
     */
    pendingInvoice: v.optional(pendingInvoiceValidator),
    /**
     * Client-generated idempotency key (one per cart). A retry after a lost
     * response finds the sale it already recorded instead of inserting a
     * second one; absent only on rows recorded before the key existed.
     */
    operationId: v.optional(v.string()),
    /**
     * Clerk user id of who rang it up. The row still belongs to the business;
     * this only tells its cashiers apart. Absent before businesses had them.
     */
    createdBy: v.optional(v.string()),
    /** When the row was folded into the sales rollups (see invoices.rolledUpAt). */
    rolledUpAt: v.optional(v.number()),
  })
    .index("by_org_createdAt", ["orgId", "createdAt"])
    .index("by_org_operation", ["orgId", "operationId"])
    /** The devoluciones recorded against one sale. */
    .index("by_org_returned", ["orgId", "returnedSaleId"])
    .index("by_rolledUpAt", ["rolledUpAt"]),

  /**
   * Sales rollup, one row per business and register day, kept in the same
   * transaction that records each ticket (see convex/analytics.ts). The
   * reports page reads a date range of these instead of the tickets
   * themselves, which a Convex query could not scan past a few busy days.
   * Every field is a signed running total, so undoing a ticket is the same
   * write with the opposite sign.
   */
  dailyTotals: defineTable({
    ...ownerFields,
    /** `YYYY-MM-DD` in the register's timezone, not the server's. */
    day: v.string(),
    tickets: v.number(),
    /** What customers paid, in integer cents: invoiced + non-invoiced. */
    revenueCents: v.number(),
    /** The part of revenueCents behind approved ARCA invoices. */
    invoicedCents: v.number(),
    /** The part of revenueCents behind sales without an invoice. */
    salesCents: v.number(),
    /** List price minus what was charged, across every discount. */
    discountCents: v.number(),
    units: v.number(),
    /** 24 slots, one per hour of the register's day. */
    hours: v.array(slotValidator),
    /** One slot per payment method seen that day. */
    payments: v.array(
      v.object({
        method: paymentMethodValidator,
        tickets: v.number(),
        cents: v.number(),
      }),
    ),
  }).index("by_org_day", ["orgId", "day"]),

  /**
   * Per-product sales rollup, one row per business, period and product, where
   * the period is a register day (`YYYY-MM-DD`) or a whole month
   * (`YYYY-MM`); every ticket updates both. A report covers its date range
   * with month rows for the whole months and day rows for the rest, so a
   * year's ranking reads ~12 periods rather than 365 (see
   * periodKeysForRange in @arca-sdk/core/analytics). Periods are always
   * looked up by exact key: the two formats interleave under a range scan.
   */
  productSales: defineTable({
    ...ownerFields,
    period: v.string(),
    /** The catalog barcode, or `custom:<description>` for a hand-typed line. */
    key: v.string(),
    /** Catalog barcode; absent for a hand-typed line. */
    barcode: v.optional(v.string()),
    /** The product name as last sold, for display without a catalog lookup. */
    name: v.string(),
    units: v.number(),
    revenueCents: v.number(),
    tickets: v.number(),
  })
    .index("by_org_period_key", ["orgId", "period", "key"])
    .index("by_org_period", ["orgId", "period"]),

  /**
   * One row per business with the Mercado Pago credentials the register
   * uses to drive a Point terminal. The access token is ciphertext (same
   * scheme as the ARCA key material); only the Start server can use it.
   * Written only since businesses existed, so `orgId` is never absent.
   */
  mercadoPagoConfig: defineTable({
    orgId: v.string(),
    accessToken: encryptedValidator,
    /** The terminal the register sends charges to ("<type>__<serial>"). */
    terminalId: v.optional(v.string()),
    /** Whether the terminal prints its own voucher too; absent → no. */
    printOnTerminal: v.optional(v.boolean()),
  }).index("by_org", ["orgId"]),

  /**
   * Every charge the register pushed to a payment terminal. The row is what
   * the browser follows live: the webhook (convex/http.ts) and the server's
   * polls both land here, and once the charge is approved the factura is
   * emitted from the frozen `request` under the same `operationId` claim as
   * a manual emission, so it can never be issued twice. Written only since
   * businesses existed, so `orgId` is never absent.
   */
  terminalPayments: defineTable({
    orgId: v.string(),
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
    .index("by_org_reference", ["orgId", "reference"])
    .index("by_org_operation", ["orgId", "operationId"])
    .index("by_order", ["orderId"])
    .index("by_org_createdAt", ["orgId", "createdAt"]),
});
