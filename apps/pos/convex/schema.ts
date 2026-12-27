import { PAYMENT_METHODS } from "@arca-sdk/core/invoice";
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
  /**
   * Headers of the layouts a chain of migrations went through after the
   * one `catalogPrefix` comes from, so the articles loaded under them are
   * still found.
   */
  formerHeaders: v.optional(v.array(v.string())),
  /** The layout this one was migrated from, while both are active. */
  replaces: v.optional(v.string()),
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

/** A line of the ticket as invoiced, denormalized so history survives catalog edits. */
/** The factura a sale is waiting on (see sales.pendingInvoice). */
export const pendingInvoiceValidator = v.object({
  /** The key of the invoiceOperations claim the emission ran under. */
  operationId: v.string(),
  invoiceClass: v.union(
    v.literal("A"),
    v.literal("ALEY"),
    v.literal("B"),
    v.literal("C"),
  ),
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
  /** Whether the ticket's global discount reached this line at all; absent → yes. */
  globalDiscountApplies: v.optional(v.boolean()),
  /**
   * Whether it also reached the units the line's promotion discounted;
   * absent → yes. False: only the units the promotion left at list price
   * took it (one unit of a 2 x $18.000, the leftover of a 2x1).
   */
  promotionGlobalDiscountApplies: v.optional(v.boolean()),
  /**
   * What the line actually charged after every discount; absent on rows
   * recorded before discounts existed (then it equals unitPrice × quantity).
   * On a return (a nota de crédito or a devolución) it is the money given
   * back for these units.
   */
  totalCents: v.optional(v.number()),
  /**
   * What one unit of the line cost the business when it was sold, the
   * counterpart of `unitPriceCents`: the product's cost at that moment
   * (`products.costPriceCents`), or for a scale label the cost of what the
   * label weighs (see unitCostOfLine in src/lib/margin.ts). Always set by
   * the server when the ticket is recorded, never taken from the caller;
   * a return carries the cost its units were sold with. Absent → not
   * known: the product had no cost loaded, the line was typed by hand, or
   * the row predates the field. The reports read the profit from it.
   */
  unitCostCents: v.optional(v.number()),
  /**
   * On a return, the 0-based index of the line of the returned ticket these
   * units come from, so a ticket returned in several visits never gives
   * back more than it sold (see returnedQuantities in @arca-sdk/core/invoice).
   * Absent on the lines of a sale.
   */
  originalLine: v.optional(v.number()),
});

/**
 * A product picture as stored in Vercel Blob: the public URL the store
 * shows and the pathname it was uploaded under, which is what identifies
 * it to delete it once replaced. Pathnames are `products/<orgId>/…`, so a
 * business can only ever point at, or delete, its own pictures (see
 * store.setProductImage).
 */
export const productImageValidator = v.object({
  url: v.string(),
  pathname: v.string(),
});

/**
 * Which products a store lists: only the ones the catalog marked as
 * published (`products.storePublished`), or every product on sale that has
 * a price of its own.
 */
export const storeCatalogValidator = v.union(
  v.literal("published"),
  v.literal("all"),
);

/**
 * An online order's lifecycle: "pending" from checkout until Mercado Pago
 * reports an approved payment for its total, then "paid"; "expired" when
 * nothing was paid within the order's lifetime (see storeServer.expireOrders).
 * A payment approved after that, a cash ticket paid late, still makes it
 * "paid": the money was taken.
 */
export const storeOrderStatusValidator = v.union(
  v.literal("pending"),
  v.literal("paid"),
  v.literal("expired"),
);

/** What the buyer types at checkout. There are no buyer accounts. */
export const storeBuyerValidator = v.object({
  name: v.string(),
  email: v.string(),
  phone: v.string(),
});

/**
 * The last payment Mercado Pago reported for an order, as fetched from its
 * API (never as the notification claimed it). `status` is Mercado Pago's
 * own ("approved", "pending", "in_process", "rejected", "refunded", …).
 */
export const storePaymentValidator = v.object({
  id: v.string(),
  status: v.string(),
  statusDetail: v.optional(v.string()),
  amountCents: v.number(),
  currency: v.string(),
  /** What was given back of it so far (a partial refund keeps it approved); absent → nothing. */
  refundedCents: v.optional(v.number()),
});

/**
 * The Mercado Pago account a store's access token collects into, as Mercado
 * Pago described it when the token was saved: its nickname, and whether it
 * is a test account, whose payments are simulated (see isTestAccount).
 */
export const storeMercadoPagoAccountValidator = v.object({
  nickname: v.optional(v.string()),
  test: v.boolean(),
});

export const subscriptionStatusValidator = v.union(
  v.literal("trialing"),
  v.literal("active"),
  v.literal("past_due"),
  v.literal("cancelled"),
);

export default defineSchema({
  /**
   * One row per business with its trial, any complimentary grant and the
   * last subscription state from Rebill. Access is derived from these by
   * subscriptionAccess (src/lib/subscription.ts), never stored.
   */
  subscriptions: defineTable({
    orgId: v.string(),
    /** Granted by the project operator, independently of Rebill and the trial. */
    complimentary: v.optional(v.boolean()),
    status: subscriptionStatusValidator,
    /** End of the free trial (ms since epoch). */
    trialEndsAt: v.number(),
    /** End of the last period that was paid for (ms since epoch). */
    paidThrough: v.optional(v.number()),
    /** Scheduled debit and provider revision, independent of the last approved payment. */
    nextChargeDate: v.optional(v.number()),
    rebillUpdatedAt: v.optional(v.number()),
    /**
     * The Rebill payment link the owner was last sent to. The first payment
     * names the link it came from, which is how it finds this row.
     */
    rebillPaymentLinkId: v.optional(v.string()),
    rebillPaymentLinkUrl: v.optional(v.string()),
    /** Opaque reference sent with new checkout URLs, required on recovered payments. */
    rebillCheckoutReference: v.optional(v.string()),
    rebillCheckoutStartedAt: v.optional(v.number()),
    /** Only allows the browser to request a refresh of this open checkout. */
    rebillReturnToken: v.optional(v.string()),
    rebillReturnCheckedAt: v.optional(v.number()),
    /** Queued duplicates from the still-open link that could yet be the first to pay. */
    rebillCheckoutCandidates: v.optional(v.array(v.string())),
    /** Duplicates queued before we recorded which link they used. */
    rebillUnknownCheckoutIds: v.optional(v.array(v.string())),
    rebillSubscriptionId: v.optional(v.string()),
    /** Rebill's own status and detail, kept to explain ours when debugging. */
    rebillStatus: v.optional(v.string()),
    rebillStatusDetail: v.optional(v.string()),
    /**
     * What is left to undo at Rebill for this business: subscriptions to
     * cancel (the loser when it ended up with two) and paid links to delete.
     * Written in the same transaction that decides them and cleared one by
     * one as Rebill confirms, so a failed call is retried instead of
     * forgotten: a subscription left alive there would keep charging.
     */
    rebillCancelIds: v.optional(v.array(v.string())),
    rebillDeleteLinkIds: v.optional(v.array(v.string())),
    /** Last four digits of the card Rebill charges, to tell the owner which. */
    cardLast4: v.optional(v.string()),
    /** When Rebill was last asked about this subscription (ms since epoch). */
    syncedAt: v.optional(v.number()),
  })
    .index("by_org", ["orgId"])
    .index("by_rebill_payment_link", ["rebillPaymentLinkId"])
    .index("by_rebill_return_token", ["rebillReturnToken"])
    .index("by_rebill_subscription", ["rebillSubscriptionId"]),

  /** Keep the owner of a spent link for late payments, even after a new checkout. */
  rebillUsedLinks: defineTable({
    linkId: v.string(),
    reference: v.optional(v.string()),
    subscriptionId: v.id("subscriptions"),
    /** A complimentary grant can close checkout while the first payment is in flight. */
    recoverFrom: v.optional(v.number()),
    /** Earliest time a clean search can end recovery, set after confirmed link deletion. */
    recoverUntil: v.optional(v.number()),
  })
    .index("by_link", ["linkId"])
    .index("by_recover_from", ["recoverFrom"]),

  /** IDs committed to cancellation, including requests still in flight at Rebill. */
  rebillRetiredSubscriptions: defineTable({
    rebillId: v.string(),
  }).index("by_rebill_id", ["rebillId"]),

  /**
   * Rebill notifications already handled, by their delivery id. Rebill
   * delivers at least once and does not timestamp what it signs, so this is
   * both the retry filter and the replay filter.
   */
  rebillWebhookEvents: defineTable({
    logId: v.string(),
    event: v.string(),
    /** Keep the first payment attributable until sync finds the business. */
    pending: v.optional(
      v.object({
        rebillSubscriptionId: v.string(),
        rebillPaymentLinkId: v.string(),
      }),
    ),
  })
    .index("by_log", ["logId"])
    .index("by_pending", ["pending"]),


  /**
   * One row per business (the Clerk organization) with the ARCA credentials +
   * emission settings.
   */
  arcaConfig: defineTable({
    orgId: v.string(),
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

  /** One hosted setup at a time per business and environment. Never stores a Clave Fiscal. */
  arcaEnrollments: defineTable({
    orgId: v.string(),
    userId: v.string(),
    environment: environmentValidator,
    lease: v.string(),
    busyUntil: v.number(),
    expiresAt: v.number(),
    alias: v.optional(v.string()),
    draft: v.optional(encryptedValidator),
  }).index("by_org_environment", ["orgId", "environment"]),

  arcaEnrollmentLimits: defineTable({
    key: v.string(),
    attempts: v.number(),
    expiresAt: v.number(),
  }).index("by_key", ["key"]),

  /** Cached WSAA login tickets (roughly 12h lifetime each). */
  wsaaTickets: defineTable({
    orgId: v.string(),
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
    orgId: v.string(),
    barcode: v.string(),
    name: v.string(),
    unitPriceCents: v.number(),
    /**
     * What the business pays its supplier for one unit, in integer cents
     * and with IVA included, like the price, so the two compare (see
     * src/lib/margin.ts). Absent → not loaded. Every ticket line copies
     * it when it is recorded (`unitCostCents` on the line), so the reports
     * know what each sale cost even after this changes. No printed receipt
     * or storefront carries it.
     */
    costPriceCents: v.optional(v.number()),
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
    /**
     * Whether a whole-ticket discount (e.g. for paying cash) reaches the
     * product at all, with or without a promotion: a product sold at a thin
     * margin opts out. Only stored when false. Next to a legacy `discount`
     * it was that discount's opt-out: the migration copies it to the
     * promotion the discount becomes and leaves it here.
     */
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
    /**
     * The catalog version (see catalogVersions) of the last write that
     * changed what the register's copy holds of the product: its name,
     * price, promotion or legacy discount, its creation or its removal.
     * The register asks for the rows past the version its copy holds
     * (products.catalogChanges) instead of downloading the catalog again.
     * Absent on rows not written that way since the field exists, which is
     * fine: a register's first load reads every product anyway.
     */
    catalogVersion: v.optional(v.number()),
    /**
     * Listed in the online store, when the store lists only published
     * products (see stores.catalog). Only ever stored as true, like
     * labelPending, so by_org_store holds exactly the published products.
     * Absent → not published.
     */
    storePublished: v.optional(v.literal(true)),
    /** What the online store shows under the name; absent → nothing. */
    description: v.optional(v.string()),
    /** The online store's picture of the product; absent → a placeholder. */
    image: v.optional(productImageValidator),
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
    /**
     * The articles without a price (unitPriceCents 0, see
     * products.listProductsWithoutPrice); deletedAt last, as in
     * by_org_promotion, so the ones on sale are an index range.
     */
    .index("by_org_price", ["orgId", "unitPriceCents", "deletedAt"])
    .index("by_org_lastSoldAt", ["orgId", "lastSoldAt"])
    .index("by_org_label_changed", ["orgId", "labelChangedAt"])
    /** The label queue: pending products, most recently changed first. */
    .index("by_org_label_pending", ["orgId", "labelPending", "labelChangedAt"])
    /** What changed for the register since a version: see catalogVersion. */
    .index("by_org_catalog_version", ["orgId", "catalogVersion"])
    /**
     * The products a store that lists only published ones shows; deletedAt
     * last, as in by_org_promotion, so the ones on sale are an index range.
     */
    .index("by_org_store", ["orgId", "storePublished", "deletedAt"])
    /** Catalog search by name; a numeric term goes through by_org_barcode instead. */
    .searchIndex("search_name", {
      searchField: "name",
      filterFields: ["orgId"],
    }),

  /**
   * One row per business, bumped by every mutation that changes what the
   * register searches by (names, barcodes, prices), which stamps the
   * products it changed with the new version (`products.catalogVersion`).
   * The register subscribes to this one small document and, when it
   * changes, fetches the products stamped past the version its in-memory
   * copy holds, instead of holding the whole catalog in a live
   * subscription.
   */
  catalogVersions: defineTable({
    orgId: v.string(),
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
    orgId: v.string(),
    name: v.string(),
    discount: productDiscountValidator,
    /**
     * Whether a whole-ticket discount stacks on the units this promotion
     * discounts. Only stored when opted out (false); the units it does not
     * reach (one of a 2 x $18.000) take the discount either way.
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
    orgId: v.string(),
    /** Scale label layouts the cash register recognises, first match wins. */
    scaleTemplates: v.array(scaleTemplateValidator),
    /**
     * Department keys for items without a code; absent → the defaults in
     * src/lib/departments.ts (an empty list is a choice and is kept).
     */
    departments: v.optional(v.array(departmentValidator)),
    /**
     * Whether a scan that does not reach the ticket (a code missing from
     * the catalog, a lookup without connection) stops the register with a
     * dialog until the cashier closes it; absent → it does.
     */
    scanErrorDialog: v.optional(v.boolean()),
  }).index("by_org", ["orgId"]),

  /**
   * Audit trail of every stockQuantity change, appended in the same mutation
   * that patches the product so the counter and its history can't diverge.
   * Ordered by _creationTime; the counter on the product stays the fast
   * source of truth for display.
   */
  stockMovements: defineTable({
    orgId: v.string(),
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
    orgId: v.string(),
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
     * Notas de crédito for a return without its sale (an admin's, at
     * today's price): the period of sales it adjusts, sent to ARCA as
     * PeriodoAsoc instead of a CbtesAsoc reference, as `YYYY-MM-DD` days.
     * Absent on facturas and on the NC of a known factura (`annulsId`).
     */
    periodoAsoc: v.optional(v.object({ from: v.string(), to: v.string() })),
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
    orgId: v.string(),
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
  })
    .index("by_org_operation", ["orgId", "operationId"])
    .index("by_status_claimedAt", ["status", "claimedAt"]),

  /**
   * Sales recorded without an ARCA invoice (e.g. while WSFE is down) and
   * the devoluciones that give some of them back. They only get a
   * non-fiscal ticket; nothing here is ever sent to ARCA. Like an approved
   * invoice, a sale consumes stock; a devolución restores it.
   */
  sales: defineTable({
    orgId: v.string(),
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
    /** The ticket lines; on a devolución, the lines given back (`originalLine`). */
    items: v.array(invoiceItemValidator),
    /**
     * Devoluciones: the sale this row gives back (some of its lines, or
     * all). A sale may be returned in several visits, never past what it
     * sold. Absent on sales.
     */
    returnedSaleId: v.optional(v.id("sales")),
    /**
     * A devolución without its sale (an admin's, at today's price): no
     * `returnedSaleId` to point at. Absent on sales and on the devolución
     * of a known sale.
     */
    returnWithoutTicket: v.optional(v.boolean()),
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
    /**
     * The online order this sale was recorded for once its payment was
     * approved (see storeServer.recordPayment). Absent for a sale rung up
     * at the register.
     */
    storeOrderId: v.optional(v.id("storeOrders")),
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
    orgId: v.string(),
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
    /**
     * What the lines sold with a known cost (`unitCostCents`) cost the
     * business, and what those same lines charged: the profit is their
     * difference (see CostTotals in @arca-sdk/core/analytics). Absent on
     * rows last written before costs were recorded → zero.
     */
    costCents: v.optional(v.number()),
    costedRevenueCents: v.optional(v.number()),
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
    orgId: v.string(),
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
    /** As in dailyTotals, for this product; absent → zero. */
    costCents: v.optional(v.number()),
    costedRevenueCents: v.optional(v.number()),
  })
    .index("by_org_period_key", ["orgId", "period", "key"])
    .index("by_org_period", ["orgId", "period"])
    /** One product's periods in order, for the days it sold (see listProductDays). */
    .index("by_org_key_period", ["orgId", "key", "period"]),

  /**
   * A business's online store, at most one: buyers browse it at
   * /store/<slug>, put products in a cart and pay through Mercado Pago
   * Checkout Pro. Only an admin changes it (store.saveStore).
   */
  stores: defineTable({
    orgId: v.string(),
    /**
     * The store's address, unique across businesses: lowercase letters,
     * digits and single dashes (see normalizeStoreSlug).
     */
    slug: v.string(),
    /** The name buyers see. */
    name: v.string(),
    /**
     * The store's own domain ("mitienda.com", see normalizeStoreDomain),
     * unique across businesses: the deployment serves the store at its
     * root there (see src/lib/storefront-host.ts). The domain must also be
     * added to the Vercel project. Absent → only /store/<slug>.
     */
    domain: v.optional(v.string()),
    /** Whether buyers can see the store and order; false closes it. */
    enabled: v.boolean(),
    catalog: storeCatalogValidator,
    /** Shown at checkout and on the order: how to pick the order up, hours. */
    checkoutNote: v.optional(v.string()),
    /**
     * The access token of the business's Mercado Pago application, which
     * the payments are collected with. Ciphertext, like the ARCA key: only
     * the TanStack Start server can read it. Absent → the store cannot
     * take orders yet.
     */
    mercadoPagoAccessToken: v.optional(encryptedValidator),
    /**
     * Whose account the access token collects into, read from Mercado Pago
     * when the token was saved, so the settings tell a test token from a
     * production one (both start with APP_USR-). Absent on a token saved
     * before it was recorded.
     */
    mercadoPagoAccount: v.optional(storeMercadoPagoAccountValidator),
    /**
     * The secret Mercado Pago signs webhook notifications with (Tus
     * integraciones → Webhooks). When set, a notification without a valid
     * signature is refused; either way the payment is fetched from Mercado
     * Pago's API before anything is recorded.
     */
    mercadoPagoWebhookSecret: v.optional(encryptedValidator),
  })
    .index("by_org", ["orgId"])
    .index("by_slug", ["slug"])
    .index("by_domain", ["domain"]),

  /**
   * An order placed in a business's online store. The lines are priced on
   * the server from the catalog at checkout (promotions included), in the
   * shape a sale stores them, so the paid order becomes a sale as it is
   * (see storeServer.recordPayment): stock, reports and a factura issued
   * later all work as for a ticket rung up at the register.
   */
  storeOrders: defineTable({
    orgId: v.string(),
    storeId: v.id("stores"),
    createdAt: v.number(),
    status: storeOrderStatusValidator,
    /**
     * Random secret the buyer's order link carries: whoever holds it can
     * see the order, nobody else (order ids alone are guessable enough).
     */
    accessToken: v.string(),
    buyer: storeBuyerValidator,
    items: v.array(invoiceItemValidator),
    /** Final amount in integer ARS cents. */
    totalCents: v.number(),
    /**
     * Client-generated idempotency key, one per checkout attempt: a retry
     * after a lost response finds this order instead of placing another.
     */
    operationId: v.string(),
    /** The Mercado Pago preference the buyer pays through, once created. */
    preferenceId: v.optional(v.string()),
    /** Where the buyer pays (the preference's init_point). */
    checkoutUrl: v.optional(v.string()),
    payment: v.optional(storePaymentValidator),
    paidAt: v.optional(v.number()),
    /** The sale the order was recorded as when paid. */
    saleId: v.optional(v.id("sales")),
    /**
     * Approved payments of the order that did not pay it: a second one
     * after it was paid (the buyer paid twice) or one for another amount
     * than its total. Mercado Pago took that money, so the business has to
     * look at it. Each keeps its latest state, so a refund shows. Oldest
     * first; absent → none (see paymentUpdate in src/lib/store.ts).
     */
    unmatchedPayments: v.optional(v.array(storePaymentValidator)),
    /**
     * Set while one of unmatchedPayments is still approved: the store page
     * lists these orders however old they are. Only ever stored as true,
     * like products.labelPending, so by_org_review holds exactly them.
     */
    paymentToReview: v.optional(v.literal(true)),
    /**
     * The refund of the paying payment that an admin last asked for from
     * the store page, kept until Mercado Pago reports the payment given
     * back: whether the units go back to stock is only known here (see
     * store.requestRefund). One Mercado Pago refused is dropped; one whose
     * outcome is unknown stays, for the notification that may still come.
     * `operationId` tells one attempt from another, so an attempt only
     * drops its own request.
     */
    refundRequest: v.optional(
      v.object({
        paymentId: v.string(),
        operationId: v.string(),
        restock: v.boolean(),
        requestedAt: v.number(),
        requestedBy: v.string(),
      }),
    ),
    /**
     * When Mercado Pago reported the paying payment refunded or charged
     * back, and the order's sale was given back (see
     * storeServer.recordPayment). Absent while the money is the business's.
     */
    refundedAt: v.optional(v.number()),
    /**
     * The devolución recorded then against the order's sale. Absent when
     * the sale had nothing left to give back or has a factura, which only
     * a nota de crédito gives back.
     */
    returnSaleId: v.optional(v.id("sales")),
  })
    .index("by_org_createdAt", ["orgId", "createdAt"])
    .index("by_store_operation", ["storeId", "operationId"])
    /** The expiry sweep: pending orders, oldest first. */
    .index("by_status_createdAt", ["status", "createdAt"])
    /** The orders with a payment for the business to review. */
    .index("by_org_review", ["orgId", "paymentToReview"]),

  /**
   * Fixed-window counters that cap how often one client may do something
   * expensive (place an order: each creates a Mercado Pago preference).
   * One row per key, reset when its window passes; the expiry sweep
   * deletes the stale ones.
   */
  storeRateLimits: defineTable({
    key: v.string(),
    windowStart: v.number(),
    count: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_windowStart", ["windowStart"]),
});
