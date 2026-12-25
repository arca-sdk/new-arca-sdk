import { v, type Infer } from "convex/values";
import {
  invoiceClassOfVoucherType,
  isCreditNoteType,
  priceReturn,
  recordsVoucherOfAnotherOperation,
  returnedItems,
  returnedQuantities,
} from "@arca-sdk/core/invoice";
import { applyRollups, assertValidUtcOffset } from "./analytics";
import { requireOrg, requireOrgId } from "./auth";
import { requireSubscription } from "./billing";
import { configForOrg } from "./config";
import { mapConcurrent } from "./effect";
import { productForBarcode, productsForBarcodes } from "./products";
import { unitCostOfLine } from "../src/lib/margin";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import {
  environmentValidator,
  invoiceItemValidator,
  paymentMethodValidator,
} from "./schema";
import type { Doc, Id } from "./_generated/dataModel";

/** The invoiceOperations row for one (business, operationId), if any. */
export function operationByKey(ctx: MutationCtx, orgId: string, operationId: string) {
  return ctx.db
    .query("invoiceOperations")
    .withIndex("by_org_operation", (q) =>
      q.eq("orgId", orgId).eq("operationId", operationId),
    )
    .unique();
}

const detailValidator = v.array(v.object({ code: v.number(), msg: v.string() }));

interface CostedTicket {
  items: Infer<typeof invoiceItemValidator>[];
  /** Same-transaction catalog rows, reused for stock only. Never persisted. */
  products: Map<string, Doc<"products">>;
}

/**
 * The lines of a ticket as they are recorded, each with what its units cost
 * the business right now (`unitCostCents`, see unitCostOfLine), read from
 * the catalog: the reports take the profit of the sale from it, whatever
 * the product costs later. A cost the caller sent is dropped, since the
 * mutations that record tickets are public. Run it on the lines of a sale
 * (or of a return without its ticket) before inserting the row; a return
 * of a known ticket takes its lines, costs included, from that ticket.
 */
export async function withUnitCosts(
  ctx: QueryCtx,
  orgId: string,
  items: Infer<typeof invoiceItemValidator>[],
): Promise<CostedTicket> {
  const codes = items.flatMap((item) =>
    item.custom ? [] : [item.productBarcode ?? item.barcode],
  );
  const rows = await productsForBarcodes(ctx, orgId, codes);
  const products = new Map(rows.map((product) => [product.barcode, product]));
  return {
    products,
    items: items.map((item) => {
      const product = !item.custom && products.get(item.productBarcode ?? item.barcode);
      // Undefined stores no cost, and replaces one the caller sent.
      const unitCostCents = product ? unitCostOfLine(item, product) : undefined;
      return { ...item, unitCostCents };
    }),
  };
}

/**
 * Subtracts every sold line from its tracked product, appends the matching
 * stockMovements rows and stamps `lastSoldAt` on every catalog product sold.
 * Must run in the same Convex transaction as the insert of the invoice/sale
 * it references, so the sale, the stock counter and the movement ledger
 * never diverge.
 *
 * Quantities are checked here rather than trusted: the mutations that call
 * this are public, and a zero or negative quantity would add stock.
 */
export async function consumeStock(
  ctx: MutationCtx,
  orgId: string,
  { items, products }: CostedTicket,
  ref: { invoiceId: Id<"invoices"> } | { saleId: Id<"sales"> },
  soldAt: number,
): Promise<void> {
  // Distinct scale labels can sell the same product. Patch it once for the
  // whole quantity, retaining each line in that product's movement ledger.
  const sold = new Map<string, number[]>();
  for (const item of items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new Error(
        `La cantidad de ${item.name} debe ser un entero positivo.`,
      );
    }
    if (item.custom) continue;
    const code = item.productBarcode ?? item.barcode;
    const quantities = sold.get(code);
    if (quantities) quantities.push(item.quantity);
    else sold.set(code, [item.quantity]);
  }
  await mapConcurrent(sold, async ([code, quantities]) => {
    const product = products.get(code);
    if (!product) return;
    // A backdated ticket must not move the stamp backwards.
    const lastSoldAt = Math.max(product.lastSoldAt ?? 0, soldAt);
    if (product.stockQuantity === undefined) {
      await ctx.db.patch(product._id, { lastSoldAt });
      return;
    }
    await ctx.db.patch(product._id, {
      lastSoldAt,
      stockQuantity: product.stockQuantity - quantities.reduce((sum, qty) => sum + qty, 0),
    });
    for (const quantity of quantities) {
      await ctx.db.insert("stockMovements", {
        orgId,
        productId: product._id,
        delta: -quantity,
        reason: "sale",
        ...ref,
      });
    }
  });
}

/**
 * The stock counterpart of a return: adds every returned line back to its
 * tracked product and appends the matching "return" movements, in the same
 * transaction as the insert of the nota de crédito or devolución it
 * references. `lastSoldAt` is left alone: a return is not a sale. Skipped
 * entirely when the goods did not go back on the shelf (`restocked` false
 * on the row), which the caller decides.
 */
export async function restoreStock(
  ctx: MutationCtx,
  orgId: string,
  items: Infer<typeof invoiceItemValidator>[],
  ref: { invoiceId: Id<"invoices"> } | { saleId: Id<"sales"> },
): Promise<void> {
  for (const item of items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new Error(
        `La cantidad de ${item.name} debe ser un entero positivo.`,
      );
    }
    if (item.custom) continue;
    const product = await productForBarcode(
      ctx,
      orgId,
      item.productBarcode ?? item.barcode,
    );
    if (!product || product.stockQuantity === undefined) continue;
    await ctx.db.patch(product._id, {
      stockQuantity: product.stockQuantity + item.quantity,
    });
    await ctx.db.insert("stockMovements", {
      orgId,
      productId: product._id,
      delta: item.quantity,
      reason: "return",
      ...ref,
    });
  }
}

/**
 * A sale a factura may still be issued for: the caller's, not a devolución,
 * not invoiced yet, with lines, and with nothing given back (a devolución
 * is not fiscal, so a factura issued after one could never be credited for
 * those units).
 */
export async function invoiceableSale(
  ctx: QueryCtx,
  orgId: string,
  source: Id<"sales"> | Doc<"sales">,
): Promise<Doc<"sales"> | null> {
  const row = typeof source === "string" ? await ctx.db.get(source) : source;
  if (
    !row ||
    row.orgId !== orgId ||
    row.returnedSaleId !== undefined ||
    row.returnWithoutTicket === true ||
    row.invoiceId !== undefined ||
    row.items.length === 0
  ) {
    return null;
  }
  const returned = await ctx.db
    .query("sales")
    .withIndex("by_org_returned", (q) =>
      q.eq("orgId", orgId).eq("returnedSaleId", row._id),
    )
    .first();
  return returned ? null : row;
}

/** Every approved nota de crédito issued against one invoice. */
export async function creditNotesOf(
  ctx: QueryCtx,
  orgId: string,
  id: Id<"invoices">,
) {
  return await ctx.db
    .query("invoices")
    .withIndex("by_org_annuls", (q) => q.eq("orgId", orgId).eq("annulsId", id))
    // Rejected NC attempts gave nothing back and must not block a retry.
    .filter((q) => q.eq(q.field("status"), "approved"))
    .collect();
}

/**
 * The lines of an approved nota de crédito as they are stored, rebuilt
 * from the invoice itself: the caller only says which lines (by
 * `originalLine`) and how many units; the identity of each line, its
 * refund and the total come from the invoice and every NC approved before
 * this one, priced as the server function did before asking ARCA. So two
 * returns of the same invoice racing each other cannot both take the last
 * unit, and a caller of this public mutation cannot restock a product the
 * invoice never sold or refund more than a line charged. The rebuilt total
 * must be the amount ARCA authorized, or the row would disagree with the
 * voucher; a mismatch is refused.
 */
async function creditNoteItems(
  ctx: MutationCtx,
  orgId: string,
  original: Doc<"invoices">,
  requested: Infer<typeof invoiceItemValidator>[],
  amountCents: number,
) {
  const sold = original.items ?? [];
  const previous = await creditNotesOf(ctx, orgId, original._id);
  const returned = returnedQuantities(
    sold.length,
    previous.map((nc) => ({ items: nc.items ?? [] })),
  );
  const lines = requested.map((item) => {
    if (item.originalLine === undefined) {
      throw new Error("La devolución apunta a una línea que la factura no tiene.");
    }
    return { line: item.originalLine, quantity: item.quantity };
  });
  const priced = priceReturn(sold, returned, lines);
  if (priced.totalCents !== amountCents) {
    throw new Error(
      "El importe de la nota de crédito no coincide con las líneas devueltas.",
    );
  }
  return returnedItems(sold, priced.lines);
}

/**
 * The voucher a nota de crédito is issued against, as its title line and
 * its printed "Asociado:" reference need it.
 */
export interface AnnulledRef {
  voucherType: number;
  pointOfSale: number;
  voucherNumber: number;
}

/**
 * Attaches to every nota de crédito the voucher it annuls. One read per NC
 * row, and those are rare on any list; the invoice rows are never edited,
 * so a stale reference cannot happen.
 */
export async function withAnnulled(
  ctx: QueryCtx,
  rows: Doc<"invoices">[],
): Promise<(Doc<"invoices"> & { annulled?: AnnulledRef })[]> {
  return await Promise.all(
    rows.map(async (row) => {
      if (row.annulsId === undefined) return row;
      const original = await ctx.db.get(row.annulsId);
      if (!original) return row;
      return {
        ...row,
        annulled: {
          voucherType: original.voucherType,
          pointOfSale: original.pointOfSale,
          voucherNumber: original.voucherNumber,
        },
      };
    }),
  );
}

/**
 * Persists the outcome of a FECAESolicitar call for the calling business: a
 * factura, or with `annulsId` a nota de crédito against one of the caller's
 * invoices.
 */
export const recordInvoice = mutation({
  args: {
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
    netAmount: v.optional(v.number()),
    ivaAmount: v.optional(v.number()),
    receptorDocTipo: v.optional(v.number()),
    receptorDocNro: v.optional(v.number()),
    receptorCondicionIVAId: v.optional(v.number()),
    globalDiscountPercent: v.optional(v.number()),
    paymentMethod: v.optional(paymentMethodValidator),
    items: v.optional(v.array(invoiceItemValidator)),
    observations: v.optional(detailValidator),
    errors: v.optional(detailValidator),
    operationId: v.optional(v.string()),
    /** Notas de crédito: the invoice credited (see the schema). */
    annulsId: v.optional(v.id("invoices")),
    /** Notas de crédito without their factura: the period they adjust (see the schema). */
    periodoAsoc: v.optional(v.object({ from: v.string(), to: v.string() })),
    /** Notas de crédito: whether the returned units go back to stock. */
    restocked: v.optional(v.boolean()),
    /** Facturas for a ticket first recorded without one: that sale (see the schema). */
    saleId: v.optional(v.id("sales")),
    /** The register's timezone offset, which decides the rollup day (see localUtcOffsetMinutes). */
    utcOffsetMinutes: v.number(),
  },
  handler: async (ctx, args) => {
    const { orgId, userId, role } = await requireOrg(ctx);
    assertValidUtcOffset(args.utcOffsetMinutes);
    const creditNote = args.annulsId !== undefined || isCreditNoteType(args.voucherType);
    // A claim taken over for reconciliation can be resolved twice: the
    // stalled request may still land after the retry recorded the voucher.
    // The approved voucher stands — nothing is written for the latecomer,
    // whether it brings the same voucher again or a rejection.
    const operation = args.operationId
      ? await operationByKey(ctx, orgId, args.operationId)
      : null;
    if (operation?.status === "recorded" && operation.invoiceId) {
      const recorded = await ctx.db.get(operation.invoiceId);
      if (recorded?.status === "approved") return recorded._id;
    }
    // The credited invoice must be the caller's own (a nota de crédito
    // pointing at someone else's row would let it read that row later),
    // and an approved NC stores lines rebuilt from that invoice, not the
    // caller's. The check comes after ARCA answered, so failing it leaves
    // the NC authorized but unrecorded and the operation claim pending (see
    // claimOperation): loud, and never a double refund.
    let items = args.items;
    /** Whether `items` were taken from the row the voucher comes from. */
    let itemsFromRow = false;
    if (args.annulsId !== undefined) {
      const original = await ctx.db.get(args.annulsId);
      if (!original || original.orgId !== orgId) {
        throw new Error("No se encontró la factura a devolver.");
      }
      // Only an approved factura of a class the register emits can be
      // credited (not a rejected attempt, not another nota de crédito),
      // and only by the nota de crédito of its own class (obs 806).
      const originalClass = invoiceClassOfVoucherType(original.voucherType);
      if (
        args.status === "approved" &&
        (original.status !== "approved" ||
          original.annulsId !== undefined ||
          isCreditNoteType(original.voucherType) ||
          originalClass === undefined ||
          !isCreditNoteType(args.voucherType) ||
          invoiceClassOfVoucherType(args.voucherType) !== originalClass)
      ) {
        throw new Error("Esa factura no admite esta nota de crédito.");
      }
      if (args.status === "approved") {
        items = await creditNoteItems(
          ctx,
          orgId,
          original,
          args.items ?? [],
          Math.round(args.amount * 100),
        );
        itemsFromRow = true;
      }
    }
    // A nota de crédito without its factura is the return of a sale nobody
    // could find, which only an admin may make (at today's price, see
    // createUnlinkedReturn): it adjusts a period instead (PeriodoAsoc), and
    // its lines are the caller's.
    if (creditNote && args.annulsId === undefined && args.status === "approved") {
      if (role !== "admin") {
        throw new Error("Solo un administrador puede devolver sin comprobante.");
      }
      if (!args.periodoAsoc) {
        throw new Error("La nota de crédito no dice qué factura ni qué período ajusta.");
      }
    }
    // A factura for a ticket first recorded without one: the sale must be
    // the caller's and still open to it, and the approved factura takes the
    // sale's own lines and total, not the caller's. Like the NC check above,
    // failing it after ARCA answered leaves the claim pending: loud, and the
    // retry reconciles the voucher instead of emitting another.
    let sale: Doc<"sales"> | null = null;
    if (args.saleId !== undefined) {
      if (creditNote) {
        throw new Error("Una nota de crédito no factura una venta.");
      }
      sale = await invoiceableSale(ctx, orgId, args.saleId);
      if (args.status === "approved") {
        if (!sale || Math.round(args.amount * 100) !== sale.totalCents) {
          throw new Error("Esa venta no admite esta factura.");
        }
        items = sale.items;
        itemsFromRow = true;
      }
    }
    // The caller's lines (a factura's own, or those of a nota de crédito
    // without its factura) are stamped with today's costs; the lines taken
    // from a row above already carry the costs they were sold with.
    const costed = items && !itemsFromRow ? await withUnitCosts(ctx, orgId, items) : null;
    if (costed) items = costed.items;
    const { utcOffsetMinutes, ...row } = { ...args, items };
    // rolledUpAt marks the row as counted whether or not it adds anything
    // (a rejected attempt adds nothing), so the backfill skips it.
    const invoiceId = await ctx.db.insert("invoices", {
      orgId,
      createdBy: userId,
      ...row,
      rolledUpAt: Date.now(),
    });

    // An approved invoice consumes stock from every tracked product it sold
    // and counts toward the sales rollups (its total counts even when the
    // caller sent no lines); an approved nota de crédito does the reverse,
    // restoring the stock (when the goods came back fit for sale) and
    // taking its amount out of the rollups; rejected attempts leave both
    // untouched.
    if (args.status === "approved") {
      if (sale) {
        // The sale already consumed the stock and sits in the rollups as a
        // ticket without invoice: it is taken out of them, and the factura
        // counted below takes its place (on the factura's day, the one the
        // IVA books go by).
        await applyRollups(
          ctx,
          orgId,
          {
            createdAt: sale.createdAt,
            utcOffsetMinutes,
            items: sale.items,
            totalCents: sale.totalCents,
            invoiced: false,
            paymentMethod: sale.paymentMethod,
          },
          -1,
        );
        await ctx.db.patch(sale._id, { invoiceId, pendingInvoice: undefined });
      } else if (!creditNote && costed) {
        await consumeStock(ctx, orgId, costed, { invoiceId }, args.createdAt);
      } else if (creditNote && args.restocked && items) {
        await restoreStock(ctx, orgId, items, { invoiceId });
      }
      await applyRollups(
        ctx,
        orgId,
        {
          createdAt: args.createdAt,
          utcOffsetMinutes,
          items: items ?? [],
          totalCents: Math.round(args.amount * 100),
          invoiced: true,
          paymentMethod: args.paymentMethod,
        },
        creditNote ? -1 : 1,
        // A nota de crédito whose goods did not go back on the shelf gives
        // the money back and keeps their cost spent.
        { countTicket: !creditNote, goodsLost: creditNote && !args.restocked },
      );
    }

    // ARCA's answer is in: a rejection settles a pending factura too, and
    // the sale goes back to being a plain ticket the cashier may invoice.
    if (sale && args.status !== "approved" && sale.pendingInvoice) {
      await ctx.db.patch(sale._id, { pendingInvoice: undefined });
    }

    // Same transaction as the insert, so the claim can never say "recorded"
    // without the invoice row existing (or stay pending after it exists).
    if (args.operationId) {
      if (operation) {
        await ctx.db.patch(operation._id, { status: "recorded", invoiceId });
      } else {
        await ctx.db.insert("invoiceOperations", {
          orgId,
          operationId: args.operationId,
          status: "recorded",
          claimedAt: args.createdAt,
          invoiceId,
        });
      }
    }

    return invoiceId;
  },
});

/**
 * How long a pending claim is taken for a request still in flight. Past it
 * the request is presumed dead (a crash, a lost connection) and a retry may
 * take the claim over to reconcile what it left behind.
 */
const IN_FLIGHT_MS = 2 * 60 * 1000;

/**
 * The token of a claim that replaces another: its `claimedAt`, which every
 * claim re-stamps, kept strictly increasing so two claims of one operation
 * never share it. A request holds its claim only while the row still carries
 * its token; one that stalled past a takeover is refused when it wakes up.
 */
function nextClaimToken(previous: number): number {
  return Math.max(Date.now(), previous + 1);
}

const attemptValidator = v.object({
  pointOfSale: v.number(),
  voucherType: v.number(),
  voucherNumber: v.number(),
});

/**
 * Atomically claims an operation id before createInvoice talks to WSFE.
 * Exactly one of three outcomes, decided inside one Convex transaction:
 *
 * - "claimed": the caller may ask ARCA for a CAE. Either no live claim
 *   existed (or the recorded attempt was rejected, which never replays), or
 *   the previous request ended without learning ARCA's answer — then
 *   `priorAttempt` is the voucher it asked for, which the caller must look
 *   up at ARCA before emitting another (see emitVoucher).
 * - "pending": another request already claimed this id and may still be in
 *   flight — the caller must NOT ask ARCA.
 * - "recorded" + the approved invoice: a previous attempt already got this
 *   factura authorized; the caller returns it instead of emitting a second.
 */
export const claimOperation = mutation({
  args: { operationId: v.string() },
  handler: async (ctx, args) =>
    claimForOrg(ctx, await requireOrgId(ctx), args.operationId),
});

/** Also used by the register when it loads the cart in the claim transaction. */
export async function claimForOrg(ctx: MutationCtx, orgId: string, operationId: string) {
  const existing = await operationByKey(ctx, orgId, operationId);
  if (!existing) {
    const token = Date.now();
    await ctx.db.insert("invoiceOperations", {
      orgId,
      operationId,
      status: "pending",
      claimedAt: token,
    });
    return { state: "claimed" as const, token };
  }
  if (existing.status === "pending" || existing.status === "ambiguous") {
    const abandoned =
      existing.status === "ambiguous" ||
      Date.now() - existing.claimedAt > IN_FLIGHT_MS;
    if (!abandoned) return { state: "pending" as const };
    // Taken over. The attempt is noted before FECAESolicitar is sent, so
    // a claim without one never reached ARCA and the retry runs fresh.
    const token = nextClaimToken(existing.claimedAt);
    await ctx.db.patch(existing._id, { status: "pending", claimedAt: token });
    return existing.attempt
      ? { state: "claimed" as const, token, priorAttempt: existing.attempt }
      : { state: "claimed" as const, token };
  }
  const invoice = existing.invoiceId
    ? await ctx.db.get(existing.invoiceId)
    : null;
  if (invoice && invoice.status === "approved") {
    return { state: "recorded" as const, invoice };
  }
  // The recorded attempt was rejected: re-claim so the retry is fresh.
  const token = nextClaimToken(existing.claimedAt);
  await ctx.db.patch(existing._id, {
    status: "pending",
    claimedAt: token,
    attempt: undefined,
  });
  return { state: "claimed" as const, token };
}

/**
 * Whether an approved voucher with this number is already recorded for
 * another operation. A retry asks before taking a voucher it found at ARCA
 * for its own: ARCA only tells the receiver and the total, and a sale of
 * the same amount emitted while this one was unresolved took that number.
 * The operation's own row does not count (a stalled request of the same
 * operation may have recorded it meanwhile; recordInvoice settles that).
 */
export const isVoucherRecordedElsewhere = query({
  args: {
    operationId: v.string(),
    pointOfSale: v.number(),
    voucherType: v.number(),
    voucherNumber: v.number(),
  },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    // Numbers restart per issuer and environment; the voucher in question
    // is one of the configured issuer's, which is who is emitting.
    const config = await configForOrg(ctx, orgId);
    if (!config) return false;
    const rows = await ctx.db
      .query("invoices")
      .withIndex("by_org_voucher", (q) =>
        q
          .eq("orgId", orgId)
          .eq("voucherType", args.voucherType)
          .eq("voucherNumber", args.voucherNumber),
      )
      .collect();
    const { operationId, ...voucher } = args;
    return rows.some((row) =>
      recordsVoucherOfAnotherOperation(
        row,
        { ...voucher, environment: config.environment, cuit: config.cuit },
        operationId,
      ),
    );
  },
});

/**
 * Notes on the claim the voucher FECAESolicitar is about to be asked for.
 * It runs BEFORE the request is sent, so whatever happens to the answer the
 * claim knows which voucher to look up at ARCA.
 */
export const noteOperationAttempt = mutation({
  args: {
    operationId: v.string(),
    /** The claim the caller holds (see nextClaimToken). */
    token: v.number(),
    attempt: attemptValidator,
  },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const existing = await operationByKey(ctx, orgId, args.operationId);
    if (
      !existing ||
      existing.status !== "pending" ||
      existing.claimedAt !== args.token
    ) {
      throw new Error("La operación ya no está en curso.");
    }
    // Recovery can reuse the original voucher. If another register took
    // its number, requesting the next one is a new emission.
    const { pointOfSale, voucherType, voucherNumber } = args.attempt;
    if (
      existing.attempt?.pointOfSale === pointOfSale &&
      existing.attempt.voucherType === voucherType &&
      existing.attempt.voucherNumber === voucherNumber
    ) {
      return;
    }
    if (!isCreditNoteType(voucherType)) await requireSubscription(ctx, orgId);
    await ctx.db.patch(existing._id, { attempt: args.attempt });
  },
});

/**
 * Lets go of a pending claim after a failure that left it unresolved, so the
 * user can retry. If no voucher was ever requested under it (validation,
 * correlativity lookup) the claim is simply freed. Once one was, ARCA may
 * have authorized it: the claim is kept as "ambiguous" with that voucher, and
 * the retry reconciles it before emitting. createInvoice deliberately does
 * not call this once it has ARCA's answer: from there only recordInvoice may
 * resolve the claim.
 */
export const releaseOperation = mutation({
  args: { operationId: v.string(), token: v.number() },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const existing = await operationByKey(ctx, orgId, args.operationId);
    // A claim taken over meanwhile is its new holder's to let go.
    if (
      !existing ||
      existing.status !== "pending" ||
      existing.claimedAt !== args.token
    ) {
      return;
    }
    if (existing.attempt) {
      await ctx.db.patch(existing._id, { status: "ambiguous" });
    } else {
      await ctx.db.delete(existing._id);
    }
  },
});

/**
 * Most rows the history page shows for one day, per table. A register does
 * not reach this in a day; if it ever does, the page says the list is cut.
 * The queries fetch one row more than this so the page can tell "exactly
 * the limit" from "cut" without a second query.
 */
export const HISTORY_DAY_LIMIT = 1000;

/**
 * How many of the latest tickets the register's "Últimos tickets" dialog
 * shows, per table. Enough to find the customer who just left and came
 * back, few enough that the list (on a screen the customer sees too) never
 * amounts to the day's takings; those stay on the history page.
 */
export const RECENT_LIMIT = 10;

/**
 * The calling business's latest RECENT_LIMIT invoices, newest first, for the
 * register's dialog; no date range, so the last ticket shows up even right
 * after midnight or after a slow day.
 */
export const listRecentInvoices = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    const rows = await ctx.db
      .query("invoices")
      .withIndex("by_org_createdAt", (q) => q.eq("orgId", orgId))
      .order("desc")
      .take(RECENT_LIMIT);
    return await withAnnulled(ctx, rows);
  },
});

/**
 * The calling business's invoices with `from <= createdAt < to`, newest first.
 * The history page asks for one calendar day at a time (see
 * src/routes/_authed.history.tsx), which keeps the result bounded without
 * paginating two tables that are merged on the client.
 */
export const listInvoices = query({
  args: { from: v.number(), to: v.number() },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const rows = await ctx.db
      .query("invoices")
      .withIndex("by_org_createdAt", (q) =>
        q.eq("orgId", orgId).gte("createdAt", args.from).lt("createdAt", args.to),
      )
      .order("desc")
      .take(HISTORY_DAY_LIMIT + 1);
    return await withAnnulled(ctx, rows);
  },
});
