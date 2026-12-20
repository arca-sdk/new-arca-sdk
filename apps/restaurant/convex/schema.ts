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

/** Existing built-in keys stay valid on both menu items and historical lines. */
const builtInCategoryValidator = v.union(
  v.literal("food"),
  v.literal("drink"),
  v.literal("dessert"),
  v.literal("other"),
);

export const menuCategoryValidator = v.union(
  builtInCategoryValidator,
  v.id("menuCategories"),
);

/**
 * Dining table lifecycle. The state is written in the same mutation that
 * touches the table's order, so it can never disagree with the order data:
 * available (no open order) → occupied (open order) → bill_requested (bill
 * asked for, unpaid) → back to available when the cashier settles. A table
 * with the bill out can drop back to occupied if the guests order more.
 */
export const tableStateValidator = v.union(
  v.literal("available"),
  v.literal("occupied"),
  v.literal("bill_requested"),
);

export const paymentMethodValidator = v.union(
  v.literal("cash"),
  v.literal("card"),
  v.literal("transfer"),
  v.literal("other"),
);

/**
 * A line of an order, denormalized from the menu item so history survives
 * carta edits. Lines are never physically deleted: a cashier removal marks
 * `voided` instead, which keeps a loss trail of who took what off the bill.
 */
export const orderItemValidator = v.object({
  /** Unique within the order (lines are append-only, so the index is stable). */
  lineId: v.string(),
  /** Absent when the item was created in flight and not saved to the carta. */
  menuItemId: v.optional(v.id("menuItems")),
  name: v.string(),
  category: menuCategoryValidator,
  /** Captured when ordered. Older lines use the category's original name. */
  categoryLabel: v.optional(v.string()),
  unitPriceCents: v.number(),
  quantity: v.number(),
  /** AlicIva Id (5 = 21%, 4 = 10,5%, …); absent → 21%. Only used for A/B. */
  ivaRateId: v.optional(v.number()),
  /** Clerk user id of the waiter/cashier who added the line. */
  addedBy: v.string(),
  addedAt: v.number(),
  /** Set when a cashier voids the line; voided lines don't count nor charge. */
  voided: v.optional(
    v.object({
      by: v.string(),
      at: v.number(),
      reason: v.optional(v.string()),
    }),
  ),
});

/**
 * A factura a settled comanda is waiting on (see orders.pendingInvoice):
 * the class and receiver as the cashier entered them, and the claim the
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
  /** The receiver as the cashier entered it (see resolveReceptor). */
  receptorCuit: v.optional(v.string()),
  receptorCondicionIVAId: v.optional(v.number()),
  receptorDoc: v.optional(v.string()),
});

/** A line as invoiced through ARCA, denormalized from the order. */
export const invoiceItemValidator = v.object({
  name: v.string(),
  unitPriceCents: v.number(),
  quantity: v.number(),
  /** AlicIva Id (5 = 21%, …); absent → 21%. */
  ivaRateId: v.optional(v.number()),
  /** What the line actually charged after the order discount. */
  totalCents: v.optional(v.number()),
});

export default defineSchema({
  /**
   * A named group of tables (floor, terrace, salón…). Everything in this app
   * is scoped by `orgId`: the restaurant is a Clerk Organization and staff
   * reach the data through their membership, never through a personal userId.
   */
  sections: defineTable({
    orgId: v.string(),
    name: v.string(),
    /** Changes to the layout, independent of orders opening and closing. */
    layoutVersion: v.optional(v.number()),
  }).index("by_org", ["orgId"]),

  /** One private working copy per cashier and section. */
  layoutDrafts: defineTable({
    orgId: v.string(),
    userId: v.string(),
    sectionId: v.id("sections"),
    layoutVersion: v.number(),
    layout: v.array(
      v.object({
        number: v.number(),
        position: v.number(),
        columns: v.number(),
        rows: v.number(),
      }),
    ),
  })
    .index("by_owner", ["orgId", "userId", "sectionId"])
    .index("by_section", ["sectionId"]),

  /** A physical table, identified by a number unique within the restaurant. */
  tables: defineTable({
    orgId: v.string(),
    sectionId: v.id("sections"),
    number: v.number(),
    /** Older layouts used a flat index into a four-column grid. */
    position: v.optional(
      v.union(v.number(), v.object({ row: v.number(), column: v.number() })),
    ),
    columns: v.optional(v.number()),
    rows: v.optional(v.number()),
    state: tableStateValidator,
    /** The open order when state ≠ available; cleared on settle/cancel. */
    currentOrderId: v.optional(v.id("orders")),
  })
    .index("by_org", ["orgId"])
    .index("by_org_number", ["orgId", "number"])
    .index("by_section", ["sectionId"]),

  /** Built-ins only need a row once a restaurant customizes its categories. */
  menuCategories: defineTable({
    orgId: v.string(),
    builtIn: v.optional(builtInCategoryValidator),
    /** Keep the original name for orders placed before label snapshots. */
    name: v.string(),
    displayName: v.optional(v.string()),
    position: v.optional(v.number()),
    archived: v.optional(v.boolean()),
  }).index("by_org_builtin", ["orgId", "builtIn"]),

  /**
   * The carta. Prices are integer cents of ARS so bill math stays exact.
   * Items are deactivated instead of deleted so old orders keep resolving.
   */
  menuItems: defineTable({
    orgId: v.string(),
    name: v.string(),
    category: menuCategoryValidator,
    unitPriceCents: v.number(),
    /** AlicIva Id (5 = 21%, 4 = 10,5%, …); absent → 21%. Only used for A/B. */
    ivaRateId: v.optional(v.number()),
    active: v.boolean(),
  }).index("by_org", ["orgId"]),

  /**
   * One visit of one table. Lives as `open` from the first seating until the
   * cashier settles (`closed`) or voids the whole visit (`canceled`). The
   * "bill requested" stage lives on the table state + `billRequestedAt`, not
   * as an order status, because it is reversible.
   */
  orders: defineTable({
    orgId: v.string(),
    tableId: v.id("tables"),
    /** Denormalized for history: the table row may be deleted later. */
    tableNumber: v.number(),
    sectionName: v.string(),
    status: v.union(
      v.literal("open"),
      v.literal("closed"),
      v.literal("canceled"),
    ),
    openedBy: v.string(),
    openedAt: v.number(),
    items: v.array(orderItemValidator),
    /** Whole-bill percentage discount (integer 1–99), cashier-only; absent → none. */
    globalDiscountPercent: v.optional(v.number()),
    billRequestedAt: v.optional(v.number()),
    closedAt: v.optional(v.number()),
    closedBy: v.optional(v.string()),
    /** Recorded on settle. `totalCents` is the amount actually charged. */
    payment: v.optional(
      v.object({
        method: paymentMethodValidator,
        totalCents: v.number(),
      }),
    ),
    /**
     * The ARCA invoice emitted on settle, when the cashier asked for one, or
     * issued later from the history for a comanda settled without it.
     */
    invoiceId: v.optional(v.id("invoices")),
    /**
     * Set when the table was settled while its factura's emission ended
     * without ARCA's answer (lost, or ARCA unreachable), or while a factura
     * is being asked for a settled comanda: what is being emitted, so the
     * retry repeats exactly that request under the same operation claim,
     * which knows the voucher to look up at ARCA first if one was requested
     * (see invoiceOperations.attempt). Cleared once ARCA's answer is
     * recorded, whichever it is.
     */
    pendingInvoice: v.optional(pendingInvoiceValidator),
  })
    .index("by_org_status", ["orgId", "status"])
    .index("by_table", ["tableId"])
    /**
     * The comandas waiting on a factura, however old: the history lists
     * them all, beyond its window of recent visits (see listRecentOrders).
     */
    .index("by_org_pendingInvoice", ["orgId", "pendingInvoice.operationId"]),

  /**
   * One row per restaurant (org) with the ARCA credentials + emission
   * settings. Same shape as apps/pos but keyed by org.
   */
  arcaConfig: defineTable({
    orgId: v.string(),
    cuit: v.number(),
    environment: environmentValidator,
    pointOfSale: v.number(),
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
  }).index("by_org", ["orgId"]),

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
    /** Whole-bill percentage discount (integer 1–99); absent → none. */
    globalDiscountPercent: v.optional(v.number()),
    /** The order behind the invoice. */
    orderId: v.optional(v.id("orders")),
    items: v.optional(v.array(invoiceItemValidator)),
    observations: v.optional(
      v.array(v.object({ code: v.number(), msg: v.string() })),
    ),
    errors: v.optional(
      v.array(v.object({ code: v.number(), msg: v.string() })),
    ),
    /**
     * The idempotency key the factura was emitted under (see
     * invoiceOperations). Absent on rows recorded before it existed.
     */
    operationId: v.optional(v.string()),
  })
    .index("by_org_createdAt", ["orgId", "createdAt"])
    /** One voucher by its number (see isVoucherRecordedElsewhere). */
    .index("by_org_voucher", ["orgId", "voucherType", "voucherNumber"])
    /** The facturas emitted for one comanda (see closeOrder). */
    .index("by_order", ["orderId"]),

  /**
   * One row per factura operation id, claimed atomically BEFORE the WSFE
   * call. FECAESolicitar happens outside any Convex transaction, so this row
   * is what makes the emission idempotent: a second request for a "pending"
   * claim is refused instead of asking ARCA again, and if the invoice row
   * can't be persisted after approval the claim stays pending, blocking
   * retries rather than authorizing twice. It also remembers the voucher
   * that was requested, so an attempt whose answer got lost is reconciled
   * with ARCA (FECompConsultar) instead of emitted twice. Same shape as
   * apps/pos and apps/web.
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
    /**
     * The voucher FECAESolicitar was last asked for under this claim, and
     * the issuer it was asked as: numbers restart per CUIT and environment,
     * so the voucher can only be looked up under the same ones (see
     * claimOperation).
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
    .index("by_org_operation", ["orgId", "operationId"])
    .index("by_status_claimedAt", ["status", "claimedAt"]),
});
