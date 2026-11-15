import {
  ArcaAmbiguousEmissionError,
  ArcaAuthError,
  ArcaNetworkError,
  describeErrorChain,
  normalizeCuit,
  underEmissionClaim,
  type ArcaClient,
  type ClaimedEmit,
  type EmissionClaimStore,
  type PadronPersonaResult,
  type VoucherEmission,
} from "@arca-sdk/core";
import {
  availableInvoiceClasses,
  cartTotals,
  computeInvoiceAmounts,
  CREDIT_NOTE_TYPE_BY_CLASS,
  fecaeAmountFields,
  CONSUMIDOR_FINAL,
  DOC_TIPO_OTRO,
  finalLineTotalsCents,
  invoiceClassLabel,
  invoiceClassOfVoucherType,
  isValidIvaRateId,
  listLineTotalCents,
  PAYMENT_METHODS,
  priceReturn,
  resolveReceptor,
  returnedItems,
  VOUCHER_TYPE_BY_CLASS,
  type InvoiceAmounts,
  type InvoiceClass,
  type PaymentMethod,
  type ProductDiscount,
  type Promotion,
} from "@arca-sdk/core/invoice";
import {
  formatCents,
  isoDateInBuenosAires,
  MAX_AMOUNT_CENTS,
  MAX_UTC_OFFSET_MINUTES,
  shiftIsoDate,
  todayInBuenosAires,
  yyyymmddInBuenosAires,
} from "@arca-sdk/core/format";
import { auth } from "@clerk/tanstack-react-start/server";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { getArcaClient, getPadronClient, loadArcaConfig } from "./arca";
import { requireSession } from "./auth";
import { callConvex } from "./convex";
import { encrypt } from "./crypto";
import {
  resolveScan,
  scanLookup,
  scannedLine,
  type ScaleTemplate,
} from "#/lib/barcodes";
import { withPromotion } from "#/lib/promotions";
import { UNLINKED_CREDIT_NOTE_ENABLED } from "#/lib/unlinked-return";

/**
 * Server functions only forward `Error.message` to the browser, and native
 * fetch reports every network problem as a bare "fetch failed" — so log the
 * full error here and rethrow with the flattened cause chain in the message.
 */
function withErrorDetail<T>(stage: string, run: () => Promise<T>): Promise<T> {
  return run().catch((error: unknown) => {
    console.error(`[${stage}]`, error);
    throw new Error(`${stage}: ${describeErrorChain(error)}`, { cause: error });
  });
}

export interface InvoiceDetailMessage {
  code: number;
  msg: string;
}

/**
 * A recorded ticket line as the register prints it: what it charged, and
 * the list price and discount rules behind that, so the ticket can show
 * each discount (see printableLines in #/lib/receipts).
 */
export interface ResultLine {
  name: string;
  quantity: number;
  unitPriceCents: number;
  discount?: ProductDiscount;
  promotionId?: string;
  globalDiscountApplies?: boolean;
  promotionGlobalDiscountApplies?: boolean;
  totalCents: number;
}

/** Lines recorded before discounts existed charged list price. */
function resultLine(
  item: Omit<ResultLine, "totalCents"> & { totalCents?: number },
): ResultLine {
  return {
    name: item.name,
    quantity: item.quantity,
    unitPriceCents: item.unitPriceCents,
    discount: item.discount,
    promotionId: item.promotionId,
    globalDiscountApplies: item.globalDiscountApplies,
    promotionGlobalDiscountApplies: item.promotionGlobalDiscountApplies,
    totalCents: item.totalCents ?? listLineTotalCents(item),
  };
}

export interface CreateInvoiceResult {
  status: "approved" | "rejected";
  invoiceClass: InvoiceClass;
  /** CbteTipo: the class's factura, or its nota de crédito for a return. */
  voucherType: number;
  voucherNumber: number;
  pointOfSale: number;
  /** Emission timestamp (ms), the same one recorded in Convex. */
  createdAt: number;
  /** Receiver as sent to WSFE (99/0 for consumidor final sin identificar). */
  receptorDocTipo: number;
  receptorDocNro: number;
  /** CondicionIVAReceptorId as sent to WSFE. */
  receptorCondicionIVAId: number;
  /** The ticket lines, for the printed ticket. */
  items: ResultLine[];
  totalCents: number;
  netCents: number;
  ivaCents: number;
  /** List-price total minus every discount; 0 when nothing was discounted. */
  discountCents: number;
  globalDiscountPercent?: number;
  cae?: string;
  /** yyyymmdd */
  caeExpiration?: string;
  errors: InvoiceDetailMessage[];
  observations: InvoiceDetailMessage[];
  /**
   * A nota de crédito without its factura: the period of sales it adjusts
   * (`YYYY-MM-DD` days), printed in place of the factura's reference.
   */
  periodo?: { from: string; to: string };
}

/**
 * Whether the request carries a Clerk session, the business active on it and
 * whether the user administers it. Used by the `_authed` layout to decide, on the server during SSR and over
 * RPC on client navigations, whether to render, bounce to /sign-in or send
 * the user to pick their business.
 */
export const getAuthState = createServerFn({ method: "GET" }).handler(
  async () => {
    const { userId, orgId, orgRole } = await auth();
    return {
      userId,
      orgId: orgId ?? null,
      isAdmin: orgRole === "org:admin",
    };
  },
);

export type SettingsView =
  | { configured: false }
  | {
      configured: true;
      cuit: number;
      environment: "production" | "homologacion";
      pointOfSale: number;
      issuerIvaCondition: "monotributo" | "responsable_inscripto";
      /** RG 1575/5477: Factura A authorized only under the retention regime. */
      facturaALeyenda: boolean;
      hasCertificate: boolean;
      hasPrivateKey: boolean;
      businessName?: string;
      businessAddress?: string;
      grossIncome?: string;
      activityStart?: string;
    };

/**
 * Public view of the caller's configuration: everything except the certificate
 * and private key contents (the UI only needs to know whether they are set).
 */
export const getSettings = createServerFn({ method: "GET" }).handler(() =>
  withErrorDetail("Lectura de configuración", async () => {
    const session = await requireSession();
    return (await callConvex(session.convex, (client) =>
      client.query(api.config.getSettings, {}),
    )) as SettingsView;
  }),
);

const saveSettingsSchema = z.object({
  cuit: z
    .number()
    .int()
    .gte(10_000_000_000, "El CUIT debe tener 11 dígitos")
    .lte(99_999_999_999, "El CUIT debe tener 11 dígitos"),
  environment: z.enum(["production", "homologacion"]),
  pointOfSale: z.number().int().positive().max(99_999),
  issuerIvaCondition: z.enum(["monotributo", "responsable_inscripto"]),
  facturaALeyenda: z.boolean().optional(),
  /** Emitter data for the printed ticket header, all optional. */
  businessName: z.string().trim().min(1).max(80).optional(),
  businessAddress: z.string().trim().min(1).max(160).optional(),
  grossIncome: z.string().trim().min(1).max(40).optional(),
  activityStart: z.string().trim().min(1).max(20).optional(),
  /** Optional on update: omit to keep the stored certificate. */
  certificatePem: z.string().trim().min(1).optional(),
  /** Optional on update: omit to keep the stored private key. */
  privateKeyPem: z.string().trim().min(1).optional(),
  privateKeyPassphrase: z.string().optional(),
});

export const saveSettings = createServerFn({ method: "POST" })
  .validator(saveSettingsSchema)
  .handler(({ data }) =>
    withErrorDetail("Guardado de configuración", async () => {
      const session = await requireSession();
      await callConvex(session.convex, (client) =>
        client.mutation(api.config.saveConfig, {
          cuit: data.cuit,
          environment: data.environment,
          pointOfSale: data.pointOfSale,
          issuerIvaCondition: data.issuerIvaCondition,
          facturaALeyenda: data.facturaALeyenda,
          businessName: data.businessName,
          businessAddress: data.businessAddress,
          grossIncome: data.grossIncome,
          activityStart: data.activityStart,
          // Key material is encrypted here, so Convex only ever sees ciphertext.
          certificatePem: data.certificatePem
            ? encrypt(data.certificatePem)
            : undefined,
          privateKeyPem: data.privateKeyPem
            ? encrypt(data.privateKeyPem)
            : undefined,
          privateKeyPassphrase: data.privateKeyPassphrase
            ? encrypt(data.privateKeyPassphrase)
            : undefined,
        }),
      );
      return { ok: true as const };
    }),
  );

/** FEDummy: checks ARCA's application, database and auth servers. */
export const checkService = createServerFn({ method: "POST" }).handler(() =>
  withErrorDetail("Prueba de conexión", async () => {
    const session = await requireSession();
    const config = await loadArcaConfig(session);
    const client = getArcaClient(session, config);
    const result = await client.wsfe.FEDummy();
    return {
      environment: config.environment,
      appServer: result.AppServer ?? "unknown",
      dbServer: result.DbServer ?? "unknown",
      authServer: result.AuthServer ?? "unknown",
    };
  }),
);

const lookupCuitSchema = z.object({
  cuit: z.string().trim().min(1, "Ingresá un CUIT"),
});

/**
 * Looks up a CUIT in ARCA's padrón (Constancia de Inscripción) to autofill the
 * settings form. Uses the SAVED certificate/key, so it only works once the
 * credentials are configured — and the certificate must have the
 * `ws_sr_constancia_inscripcion` service linked in ARCA's portal.
 */
export const lookupCuit = createServerFn({ method: "POST" })
  .validator(lookupCuitSchema)
  .handler(({ data }): Promise<PadronPersonaResult> =>
    withErrorDetail("Consulta al padrón", async () => {
      const session = await requireSession();

      let cuit: number;
      try {
        cuit = normalizeCuit(data.cuit);
      } catch {
        throw new Error(
          "El CUIT ingresado no es válido (revisá el dígito verificador).",
        );
      }

      const config = await loadArcaConfig(session);
      const client = getPadronClient(session, config);

      try {
        return await client.getPersona(cuit);
      } catch (error) {
        // A WSAA login failure here almost always means the certificate is
        // not linked to the padrón service in ARCA's portal.
        if (error instanceof ArcaAuthError) {
          throw new Error(
            "ARCA rechazó la autenticación para el padrón. Vinculá el " +
              'servicio "Consulta a Padrón — Constancia de Inscripción" ' +
              "(ws_sr_constancia_inscripcion) a tu certificado en el " +
              "Administrador de Relaciones de Clave Fiscal y reintentá.",
            { cause: error },
          );
        }
        throw error;
      }
    }),
  );

/** Product row as stored in Convex (see convex/schema.ts). */
interface ProductRow {
  _id: string;
  barcode: string;
  name: string;
  unitPriceCents: number;
  ivaRateId?: number;
  promotionId?: string;
  /** Legacy own discount, until converted (see convex/schema.ts). */
  discount?: ProductDiscount;
  /** Whether a whole-ticket discount reaches the product at all; absent → yes. */
  globalDiscountApplies?: boolean;
}

const quantitySchema = z.number().int().positive().max(9_999);

/**
 * A ticket line as the register sends it. A catalog product is only its
 * code and count (the price is looked up here). A custom line — an item
 * that is not in the catalog — carries the name and price the cashier typed,
 * which is the one place the browser sets a price on purpose; the server
 * still bounds it and validates the IVA rate.
 */
const itemSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("product"),
    barcode: z.string().trim().min(1),
    quantity: quantitySchema,
  }),
  z.object({
    kind: z.literal("custom"),
    name: z.string().trim().min(1, "El ítem necesita un nombre").max(80),
    unitPriceCents: z.number().int().positive().max(MAX_AMOUNT_CENTS),
    quantity: quantitySchema,
    ivaRateId: z
      .number()
      .int()
      .refine(isValidIvaRateId, "Alícuota de IVA desconocida")
      .optional(),
  }),
]);

const itemsSchema = z.array(itemSchema).min(1, "El ticket está vacío");
export type CartRequestItem = z.infer<typeof itemSchema>;

/** Whole-ticket discount (e.g. cash payment), integer percent 1–99. */
const globalDiscountPercentSchema = z.number().int().min(1).max(99).optional();

/** How the customer paid; only the reports care, ARCA never sees it. */
const paymentMethodSchema = z.enum(PAYMENT_METHODS).optional();

/**
 * The register's timezone as minutes to add to UTC (see
 * localUtcOffsetMinutes). Decides which day and hour the ticket counts
 * toward in the sales rollups, so it comes from the browser, whose clock the
 * cashier lives by, not from the server's.
 */
const utcOffsetMinutesSchema = z
  .number()
  .int()
  .min(-MAX_UTC_OFFSET_MINUTES)
  .max(MAX_UTC_OFFSET_MINUTES);

/** A priced ticket line, in the shape `invoiceItemValidator` stores. */
interface ResolvedLine {
  barcode: string;
  productBarcode?: string;
  custom?: boolean;
  name: string;
  unitPriceCents: number;
  quantity: number;
  ivaRateId?: number;
  discount?: ProductDiscount;
  promotionId?: string;
  globalDiscountApplies?: boolean;
  promotionGlobalDiscountApplies?: boolean;
}

/**
 * Resolves the scanned codes against the caller's catalog. Prices and
 * discounts come from Convex, never from the browser, so the total can't be
 * tampered with; the product's promotion is resolved again here
 * (src/lib/promotions.ts), and a scale label's amount is re-read from the
 * code itself with the same templates the register used
 * (src/lib/barcodes.ts). Custom lines are the deliberate exception: their
 * price is the cashier's input, already bounded by the schema, and they
 * carry no discount.
 */
async function resolveLines(
  session: Awaited<ReturnType<typeof requireSession>>,
  items: z.infer<typeof itemsSchema>,
): Promise<ResolvedLine[]> {
  const [templates, promotions] = await Promise.all([
    callConvex(session.convex, (convex) =>
      convex.query(api.settings.getScaleTemplates, {}),
    ) as Promise<ScaleTemplate[]>,
    callConvex(session.convex, (convex) =>
      convex.query(api.promotions.listPromotions, {}),
    ) as Promise<Promotion[]>,
  ]);
  const barcodes = [
    ...new Set(
      items.flatMap((item) =>
        item.kind === "product"
          ? scanLookup(item.barcode, templates).barcodes
          : [],
      ),
    ),
  ];
  const catalog =
    barcodes.length === 0
      ? []
      : ((await callConvex(session.convex, (convex) =>
          convex.query(api.products.productsByBarcodes, { barcodes }),
        )) as ProductRow[]);

  return items.map((item): ResolvedLine => {
    if (item.kind === "custom") {
      return {
        barcode: "",
        custom: true,
        name: item.name,
        unitPriceCents: item.unitPriceCents,
        quantity: item.quantity,
        ivaRateId: item.ivaRateId,
      };
    }
    const resolved = resolveScan(item.barcode, templates, catalog);
    if (!resolved) {
      throw new Error(`El código ${item.barcode} ya no está en el catálogo.`);
    }
    const line = scannedLine(
      item.barcode,
      withPromotion(resolved.product, promotions),
      resolved.scale,
    );
    return {
      barcode: line.barcode,
      productBarcode: line.productBarcode,
      name: line.name,
      unitPriceCents: line.unitPriceCents,
      quantity: item.quantity,
      ivaRateId: line.ivaRateId,
      discount: line.discount,
      promotionId: line.promotionId,
      globalDiscountApplies: line.globalDiscountApplies,
      promotionGlobalDiscountApplies: line.promotionGlobalDiscountApplies,
    };
  });
}

export interface CreateSaleResult {
  /** Timestamp (ms) recorded in Convex; the ticket prints this date. */
  createdAt: number;
  /** The ticket lines, for the printed ticket. */
  items: ResultLine[];
  totalCents: number;
  /** List-price total minus every discount; 0 when nothing was discounted. */
  discountCents: number;
  globalDiscountPercent?: number;
  paymentMethod?: PaymentMethod;
}

/**
 * Records a sale that is not invoiced through ARCA (the fallback while WSFE
 * is unreachable): the lines are priced from the catalog, stored with the
 * ticket total and the stock is consumed, exactly like an approved invoice
 * minus the CAE. The browser then prints the non-fiscal ticket.
 */
export const createSale = createServerFn({ method: "POST" })
  .validator(
    z.object({
      items: itemsSchema,
      globalDiscountPercent: globalDiscountPercentSchema,
      paymentMethod: paymentMethodSchema,
      /** Per-cart idempotency key; a retry with the same key is a no-op. */
      operationId: z.string().uuid(),
      utcOffsetMinutes: utcOffsetMinutesSchema,
    }),
  )
  .handler(({ data }): Promise<CreateSaleResult> =>
    withErrorDetail("Registro de venta", async () => {
      const session = await requireSession();
      const lines = await resolveLines(session, data.items);
      const totals = cartTotals(lines, data.globalDiscountPercent);
      if (totals.totalCents <= 0) {
        throw new Error("El total con descuentos debe ser mayor a cero.");
      }
      const lineTotals = finalLineTotalsCents(lines, data.globalDiscountPercent);
      const recordedItems = lines.map((line, index) => ({
        ...line,
        totalCents: lineTotals[index]!,
      }));

      // On a replay this is the sale recorded by the first attempt, so the
      // result (and the ticket) describe what was actually stored.
      const sale = (await callConvex(session.convex, (convex) =>
        convex.mutation(api.sales.recordSale, {
          createdAt: Date.now(),
          totalCents: totals.totalCents,
          globalDiscountPercent: data.globalDiscountPercent,
          paymentMethod: data.paymentMethod,
          items: recordedItems,
          operationId: data.operationId,
          utcOffsetMinutes: data.utcOffsetMinutes,
        }),
      )) as Doc<"sales">;
      return saleResult(sale);
    }),
  );

/** A recorded sale as the register shows and prints it. */
function saleResult(sale: Doc<"sales">): CreateSaleResult {
  const listCents = sale.items.reduce(
    (sum, item) => sum + listLineTotalCents(item),
    0,
  );
  return {
    createdAt: sale.createdAt,
    items: sale.items.map(resultLine),
    totalCents: sale.totalCents,
    discountCents: listCents - sale.totalCents,
    globalDiscountPercent: sale.globalDiscountPercent,
    paymentMethod: sale.paymentMethod,
  };
}

const createInvoiceSchema = z.object({
  items: itemsSchema,
  invoiceClass: z.enum(["A", "ALEY", "B", "C"]),
  globalDiscountPercent: globalDiscountPercentSchema,
  paymentMethod: paymentMethodSchema,
  /** Per-cart idempotency key; a retry with the same key replays the result. */
  operationId: z.string().uuid(),
  utcOffsetMinutes: utcOffsetMinutesSchema,
  /** Class-A family (A/ALEY): receiver CUIT (required). */
  receptorCuit: z.string().trim().optional(),
  /** Class-A family: receiver's IVA condition (defaults to Responsable Inscripto). */
  receptorCondicionIVAId: z.number().int().optional(),
  /** Factura B: optional DNI or CUIT (needed above the RG 4444 threshold). */
  receptorDoc: z.string().trim().optional(),
});

/**
 * Rebuilds the createInvoice result from the row a previous attempt recorded,
 * so a replay describes exactly what ARCA authorized, not the current cart.
 */
function resultFromRecorded(row: Doc<"invoices">): CreateInvoiceResult {
  const invoiceClass = invoiceClassOfVoucherType(row.voucherType);
  if (!invoiceClass) {
    throw new Error(
      `La factura registrada tiene un tipo inesperado (${row.voucherType}).`,
    );
  }
  const items = (row.items ?? []).map((item) => ({
    ...item,
    totalCents: item.totalCents ?? listLineTotalCents(item),
  }));
  const listCents = items.reduce(
    (sum, item) => sum + listLineTotalCents(item),
    0,
  );
  const totalCents = Math.round(row.amount * 100);
  return {
    status: row.status,
    invoiceClass,
    voucherType: row.voucherType,
    voucherNumber: row.voucherNumber,
    pointOfSale: row.pointOfSale,
    createdAt: row.createdAt,
    receptorDocTipo: row.receptorDocTipo ?? DOC_TIPO_OTRO,
    receptorDocNro: row.receptorDocNro ?? 0,
    receptorCondicionIVAId: row.receptorCondicionIVAId ?? CONSUMIDOR_FINAL,
    items: items.map(resultLine),
    totalCents,
    netCents:
      row.netAmount === undefined ? totalCents : Math.round(row.netAmount * 100),
    ivaCents: Math.round((row.ivaAmount ?? 0) * 100),
    discountCents: listCents - totalCents,
    globalDiscountPercent: row.globalDiscountPercent,
    cae: row.cae,
    caeExpiration: row.caeExpiration,
    errors: row.errors ?? [],
    observations: row.observations ?? [],
    periodo: row.periodoAsoc,
  };
}

/**
 * Runs an ARCA emission under its idempotency claim (see underEmissionClaim),
 * kept in Convex's invoiceOperations. The key is claimed atomically before
 * WSFE is asked anything, so a concurrent request is refused instead of
 * authorizing a second voucher, and a retry after a lost response gets the
 * recorded voucher back through `onRecorded`. Rejected attempts are not
 * replayed — a retry gets a fresh request.
 *
 * `run` emits through the `emit` it receives, which notes the voucher on
 * the claim before FECAESolicitar is sent. If the request then ends without
 * ARCA's answer (and FECompConsultar can't settle it), the claim keeps that
 * voucher and the retry looks it up before asking for another — the sale is
 * never authorized twice. A failure before anything was sent frees the
 * claim; once ARCA answered, only recordInvoice may resolve it — if
 * persisting fails, the claim stays pending until a retry reconciles it.
 */
function underOperationClaim<T>(
  session: Awaited<ReturnType<typeof requireSession>>,
  operationId: string,
  onRecorded: (row: Doc<"invoices">) => T,
  run: (emit: ClaimedEmit) => Promise<T>,
): Promise<T> {
  const store: EmissionClaimStore<Doc<"invoices">> = {
    claim: () =>
      callConvex(session.convex, (convex) =>
        convex.mutation(api.invoices.claimOperation, { operationId }),
      ),
    noteAttempt: async (attempt, token) => {
      await callConvex(session.convex, (convex) =>
        convex.mutation(api.invoices.noteOperationAttempt, {
          operationId,
          token,
          attempt,
        }),
      );
    },
    release: async (token) => {
      await callConvex(session.convex, (convex) =>
        convex.mutation(api.invoices.releaseOperation, { operationId, token }),
      ).catch((releaseError: unknown) => {
        console.error("[Liberación de operación]", releaseError);
      });
    },
    isRecordedElsewhere: (voucher) =>
      callConvex(session.convex, (convex) =>
        convex.query(api.invoices.isVoucherRecordedElsewhere, {
          operationId,
          ...voucher,
        }),
      ),
  };
  return underEmissionClaim(store, onRecorded, run, {
    pending:
      "Ya hay una emisión en curso o sin resultado registrado para este " +
      "ticket. Esperá unos minutos y reintentá sin modificarlo: se consulta a ARCA " +
      "antes de emitir de nuevo.",
    ambiguous:
      "No se pudo confirmar si ARCA autorizó el comprobante. Reintentá " +
      "sin modificar el ticket: se consulta a ARCA antes de emitir de nuevo, así no se " +
      "duplica.",
  });
}

/** One voucher as ARCA is asked for it; `emit` gives it its number. */
interface VoucherRequest {
  voucherType: number;
  invoiceClass: InvoiceClass;
  receptor: { docTipo: number; docNro: number; condicionIVAId: number };
  amounts: InvoiceAmounts;
  /**
   * Notas de crédito: the voucher credited, sent as the mandatory CbtesAsoc
   * reference (rule 1491), with its date (1502) and the issuer's CUIT.
   */
  asociado?: {
    voucherType: number;
    pointOfSale: number;
    voucherNumber: number;
    createdAt: number;
  };
  /**
   * Notas de crédito without a voucher to credit: the period of sales they
   * adjust, sent as PeriodoAsoc instead (rules 10197, 10208), as
   * `YYYY-MM-DD` days.
   */
  periodo?: { from: string; to: string };
}

/**
 * Asks WSFE for the CAE of one voucher (a factura or a nota de crédito) at
 * the configured point of sale, in pesos, for products.
 */
function requestCae(
  client: ArcaClient,
  config: { pointOfSale: number; cuit: number },
  request: VoucherRequest,
  emit: ClaimedEmit,
): Promise<VoucherEmission> {
  return emit(client.wsfe, {
    pointOfSale: config.pointOfSale,
    voucherType: request.voucherType,
    detail: {
      Concepto: 1, // Productos
      DocTipo: request.receptor.docTipo,
      DocNro: request.receptor.docNro,
      CbteFch: todayInBuenosAires(),
      ...fecaeAmountFields(request.amounts, request.invoiceClass),
      ...(request.asociado
        ? {
            CbtesAsoc: {
              CbteAsoc: [
                {
                  Tipo: request.asociado.voucherType,
                  PtoVta: request.asociado.pointOfSale,
                  Nro: request.asociado.voucherNumber,
                  Cuit: String(config.cuit),
                  CbteFch: yyyymmddInBuenosAires(request.asociado.createdAt),
                },
              ],
            },
          }
        : {}),
      ...(request.periodo
        ? {
            PeriodoAsoc: {
              FchDesde: request.periodo.from.replaceAll("-", ""),
              FchHasta: request.periodo.to.replaceAll("-", ""),
            },
          }
        : {}),
      MonId: "PES",
      MonCotiz: 1,
      CondicionIVAReceptorId: request.receptor.condicionIVAId,
    },
  });
}

/** The class and receiver of a factura as the cashier entered them. */
type InvoiceChoice = Omit<
  NonNullable<Doc<"sales">["pendingInvoice"]>,
  "operationId"
>;

/**
 * createInvoice's outcome when the emission ended without ARCA's answer
 * (see leftUnanswered): the cart was recorded as a ticket without invoice,
 * waiting on the factura (see sales.pendingInvoice). The customer has paid
 * and leaves with that ticket, and the register goes on to the next one —
 * tickets waiting on a factura never hold each other up. The factura is
 * retried from the latest tickets, where the retry asks ARCA about the
 * voucher already requested, if one was, before emitting another.
 */
export interface PendingInvoiceResult {
  status: "pending";
  sale: CreateSaleResult;
}

/** Carries a PendingInvoiceResult out of the claim, which must see a failure to keep the attempt. */
class InvoiceLeftPending extends Error {
  constructor(
    readonly result: PendingInvoiceResult,
    cause: unknown,
  ) {
    super("La factura quedó pendiente de confirmar.", { cause });
  }
}

/**
 * Whether an emission failed for want of ARCA's answer, as opposed to ARCA
 * (or a validation) saying no: the request went out and its outcome stayed
 * unknown, or ARCA could not be reached at all — WSFE, or the WSAA login in
 * front of it. Either way the sale happened and its factura is owed, so the
 * ticket is kept waiting on it instead of holding up the register.
 */
function leftUnanswered(error: unknown): boolean {
  return (
    error instanceof ArcaAmbiguousEmissionError ||
    error instanceof ArcaNetworkError ||
    (error instanceof ArcaAuthError && error.cause instanceof ArcaNetworkError)
  );
}

/** A factura about to be emitted: the ticket's lines as charged, and who it is for. */
interface FacturaDraft {
  choice: InvoiceChoice;
  /** The lines with their final charged totals. */
  items: Doc<"sales">["items"];
  globalDiscountPercent?: number;
  paymentMethod?: PaymentMethod;
  /**
   * The ticket without invoice this factura is issued for, when it was
   * recorded first, with the total it charged: the factura must be for
   * exactly that (recordInvoice checks it again, but by then ARCA has
   * already authorized the voucher).
   */
  sale?: { id: Id<"sales">; totalCents: number };
}

/**
 * Emits the factura of one ticket under the claim `emit` belongs to and
 * records ARCA's answer. The amounts come from the lines' charged totals,
 * one gross line per ticket line at its IVA rate — the same totals per rate
 * a cart yields, so a factura issued for a recorded sale repeats the
 * request its cart would have sent.
 *
 * WSFEv1 authorizes voucher totals, not line items — the item detail is
 * recorded alongside the invoice in Convex and belongs on the printed ticket.
 *
 * `hooks.beforeEmit` runs once the request is known to be valid and before
 * anything is asked of ARCA; if it throws, nothing is sent. When the
 * emission then fails, `hooks.onFailed` runs before the error goes on to
 * the claim (which keeps the voucher if one was requested), and is told
 * whether ARCA's answer is what is missing (see leftUnanswered).
 */
async function emitFactura(
  session: Awaited<ReturnType<typeof requireSession>>,
  draft: FacturaDraft,
  operation: { operationId: string; utcOffsetMinutes: number },
  emit: ClaimedEmit,
  hooks: {
    beforeEmit?: () => Promise<void>;
    onFailed?: (error: unknown, unanswered: boolean) => Promise<void>;
  },
): Promise<CreateInvoiceResult> {
  const config = await loadArcaConfig(session);
  const client = getArcaClient(session, config);
  const { invoiceClass } = draft.choice;

  const allowedClasses = availableInvoiceClasses(
    config.issuerIvaCondition,
    config.facturaALeyenda,
  );
  if (!allowedClasses.includes(invoiceClass)) {
    throw new Error(
      config.issuerIvaCondition === "monotributo"
        ? "Un Monotributista solo puede emitir Factura C."
        : `Según la configuración del emisor solo se puede emitir ${allowedClasses
            .map((c) => invoiceClassLabel(VOUCHER_TYPE_BY_CLASS[c]))
            .join(" o ")}.`,
    );
  }
  const receptor = resolveReceptor(draft.choice, config.cuit);

  const items = draft.items.map((item) => ({
    ...item,
    totalCents: item.totalCents ?? listLineTotalCents(item),
  }));
  const amounts = computeInvoiceAmounts(
    items.map((item) => ({
      unitPriceCents: item.totalCents,
      quantity: 1,
      ivaRateId: item.ivaRateId,
    })),
  );
  if (amounts.totalCents <= 0) {
    throw new Error("El total con descuentos debe ser mayor a cero.");
  }
  // A sale recorded before lines kept their charged total falls back to
  // list prices, which a discounted ticket did not pay.
  if (draft.sale && amounts.totalCents !== draft.sale.totalCents) {
    throw new Error(
      "El ticket no guarda el importe cobrado por línea, así que no se " +
        "puede facturar desde acá.",
    );
  }
  const listCents = items.reduce((sum, item) => sum + listLineTotalCents(item), 0);

  await hooks.beforeEmit?.();
  const outcome = await requestCae(
    client,
    config,
    {
      voucherType: VOUCHER_TYPE_BY_CLASS[invoiceClass],
      invoiceClass,
      receptor,
      amounts,
    },
    emit,
  ).catch(async (error: unknown) => {
    await hooks.onFailed?.(error, leftUnanswered(error));
    throw error;
  });
  // The voucher ARCA answered about: a reconciled retry gets back the one
  // its first attempt requested.
  const { pointOfSale, voucherType, voucherNumber } = outcome.voucher;

  const createdAt = Date.now();
  await callConvex(session.convex, (convex) =>
    convex.mutation(api.invoices.recordInvoice, {
      createdAt,
      environment: config.environment,
      cuit: config.cuit,
      pointOfSale,
      voucherType,
      voucherNumber,
      amount: amounts.totalCents / 100,
      currency: "PES",
      status: outcome.status,
      cae: outcome.cae,
      caeExpiration: outcome.caeExpiration,
      netAmount: amounts.netCents / 100,
      ivaAmount: amounts.ivaCents / 100,
      receptorDocTipo:
        receptor.docTipo === DOC_TIPO_OTRO ? undefined : receptor.docTipo,
      receptorDocNro:
        receptor.docTipo === DOC_TIPO_OTRO ? undefined : receptor.docNro,
      receptorCondicionIVAId: receptor.condicionIVAId,
      globalDiscountPercent: draft.globalDiscountPercent,
      paymentMethod: draft.paymentMethod,
      items,
      observations:
        outcome.observations.length > 0 ? outcome.observations : undefined,
      errors: outcome.errors.length > 0 ? outcome.errors : undefined,
      operationId: operation.operationId,
      saleId: draft.sale?.id,
      utcOffsetMinutes: operation.utcOffsetMinutes,
    }),
  );

  return {
    status: outcome.status,
    invoiceClass,
    voucherType,
    voucherNumber,
    pointOfSale,
    createdAt,
    receptorDocTipo: receptor.docTipo,
    receptorDocNro: receptor.docNro,
    receptorCondicionIVAId: receptor.condicionIVAId,
    items: items.map(resultLine),
    totalCents: amounts.totalCents,
    netCents: amounts.netCents,
    ivaCents: amounts.ivaCents,
    discountCents: listCents - amounts.totalCents,
    globalDiscountPercent: draft.globalDiscountPercent,
    cae: outcome.cae,
    caeExpiration: outcome.caeExpiration,
    errors: outcome.errors,
    observations: outcome.observations,
  };
}

/**
 * Emits the factura of a ticket already recorded without one, under the
 * claim `emit` belongs to. A sale waiting on a factura repeats exactly that
 * one (class and receiver), whatever the caller asks for: only the same
 * request can be matched to the voucher the claim remembers. If ARCA's
 * answer is lost (again), the sale is left waiting on this factura.
 */
function emitSaleFactura(
  session: Awaited<ReturnType<typeof requireSession>>,
  sale: Doc<"sales">,
  choice: InvoiceChoice,
  operation: { operationId: string; utcOffsetMinutes: number },
  emit: ClaimedEmit,
): Promise<CreateInvoiceResult> {
  const { operationId: _, ...pendingChoice } = sale.pendingInvoice ?? {
    operationId: operation.operationId,
    ...choice,
  };
  return emitFactura(
    session,
    {
      choice: pendingChoice,
      items: sale.items,
      globalDiscountPercent: sale.globalDiscountPercent,
      paymentMethod: sale.paymentMethod,
      sale: { id: sale._id, totalCents: sale.totalCents },
    },
    operation,
    emit,
    {
      // The ticket is flagged as waiting on this factura BEFORE ARCA is
      // asked, and nothing is sent if the flag cannot be written: a ticket
      // whose factura ARCA may hold must never look free to be returned
      // (a devolución would close it to that factura for good). ARCA's
      // answer, either one, takes the flag off in recordInvoice.
      // The write also proves this claim is the one invoicing the ticket:
      // it throws if another operation flagged it since `sale` was read.
      beforeEmit: async () => {
        await callConvex(session.convex, (convex) =>
          convex.mutation(api.sales.markPendingInvoice, {
            saleId: sale._id,
            pendingInvoice: {
              operationId: operation.operationId,
              ...pendingChoice,
            },
          }),
        );
      },
      // A failure that is not ARCA's silence sent nothing the ticket could
      // be waiting on, so a flag put on just now comes off again (one that
      // was already there belongs to an earlier, unresolved attempt). If
      // this write fails the ticket merely stays flagged, which is safe.
      onFailed: async (_error, unanswered) => {
        if (unanswered || sale.pendingInvoice) return;
        await callConvex(session.convex, (convex) =>
          convex.mutation(api.sales.clearPendingInvoice, {
            saleId: sale._id,
            operationId: operation.operationId,
          }),
        ).catch((clearError: unknown) => {
          console.error("[Factura pendiente]", clearError);
        });
      },
    },
  );
}

/**
 * Issues the factura (A, B or C) of the cart. For catalog products the
 * client only sends barcode + quantity and the price comes from Convex, so
 * the browser can't tamper with the total; a custom line (not in the
 * catalog) is the cashier's own price.
 *
 * Idempotent on `operationId` (see underOperationClaim). When the emission
 * ends without ARCA's answer the cart is recorded as a ticket without
 * invoice waiting on its factura (see PendingInvoiceResult): the sale
 * happened either way, and a ticket that can no longer be edited is what
 * the retry needs to be matched against the voucher already requested.
 */
export const createInvoice = createServerFn({ method: "POST" })
  .validator(createInvoiceSchema)
  .handler(({ data }): Promise<CreateInvoiceResult | PendingInvoiceResult> =>
    withErrorDetail("Creación de factura", async () => {
      const session = await requireSession();
      const operation = {
        operationId: data.operationId,
        utcOffsetMinutes: data.utcOffsetMinutes,
      };
      const { invoiceClass, receptorCuit, receptorCondicionIVAId, receptorDoc } = data;
      const choice = { invoiceClass, receptorCuit, receptorCondicionIVAId, receptorDoc };
      try {
        return await underOperationClaim(
          session,
          data.operationId,
          resultFromRecorded,
          async (emit) => {
            // A replay of a cart already left pending: the factura is the
            // recorded sale's, not a second ticket.
            const saved = await callConvex(session.convex, (convex) =>
              convex.query(api.sales.getSaleByOperation, {
                operationId: data.operationId,
              }),
            );
            if (saved) {
              const sale = await callConvex(session.convex, (convex) =>
                convex.query(api.sales.getInvoiceable, { saleId: saved._id }),
              );
              if (!sale) {
                throw new Error(
                  "Esta venta ya quedó guardada como ticket y no admite otra " +
                    "factura: ya fue facturada o tiene devoluciones.",
                );
              }
              return await emitSaleFactura(session, sale, choice, operation, emit);
            }

            const lines = await resolveLines(session, data.items);
            const lineTotals = finalLineTotalsCents(
              lines,
              data.globalDiscountPercent,
            );
            const items = lines.map((line, index) => ({
              ...line,
              totalCents: lineTotals[index]!,
            }));
            const totalCents = lineTotals.reduce((sum, cents) => sum + cents, 0);
            return await emitFactura(
              session,
              {
                choice,
                items,
                globalDiscountPercent: data.globalDiscountPercent,
                paymentMethod: data.paymentMethod,
              },
              operation,
              emit,
              {
                onFailed: async (error, unanswered) => {
                  if (!unanswered) return;
                  const sale = (await callConvex(session.convex, (convex) =>
                    convex.mutation(api.sales.recordSale, {
                      createdAt: Date.now(),
                      totalCents,
                      globalDiscountPercent: data.globalDiscountPercent,
                      paymentMethod: data.paymentMethod,
                      items,
                      operationId: data.operationId,
                      pendingInvoice: {
                        operationId: data.operationId,
                        ...choice,
                      },
                      utcOffsetMinutes: data.utcOffsetMinutes,
                    }),
                  ).catch((saleError: unknown) => {
                    // Nothing was saved: the cart stays, and the ambiguity
                    // error tells the cashier to retry it untouched.
                    console.error("[Venta con factura pendiente]", saleError);
                    return undefined;
                  })) as Doc<"sales"> | undefined;
                  if (sale) {
                    throw new InvoiceLeftPending(
                      { status: "pending", sale: saleResult(sale) },
                      error,
                    );
                  }
                },
              },
            );
          },
        );
      } catch (error) {
        if (error instanceof InvoiceLeftPending) {
          console.error("[Factura pendiente]", error.cause);
          return error.result;
        }
        throw error;
      }
    }),
  );

const invoiceSaleSchema = z.object({
  saleId: z.string().min(1),
  invoiceClass: z.enum(["A", "ALEY", "B", "C"]),
  utcOffsetMinutes: utcOffsetMinutesSchema,
  /** Class-A family (A/ALEY): receiver CUIT (required). */
  receptorCuit: z.string().trim().optional(),
  /** Class-A family: receiver's IVA condition (defaults to Responsable Inscripto). */
  receptorCondicionIVAId: z.number().int().optional(),
  /** Factura B: optional DNI or CUIT (needed above the RG 4444 threshold). */
  receptorDoc: z.string().trim().optional(),
});

/**
 * Issues the factura of a ticket recorded without one: the cashier used
 * the wrong shortcut, the customer asked for it afterwards, ARCA was down,
 * or a factura's emission was left pending (then this is its retry, and
 * the class and receiver are the pending ones). The sale keeps its stock
 * movement; its place in the lists and rollups goes to the factura (see
 * recordInvoice).
 *
 * Idempotent per sale: the claim is the pending factura's, or else keyed
 * by the sale, so a second request never emits a second factura.
 */
export const invoiceSale = createServerFn({ method: "POST" })
  .validator(invoiceSaleSchema)
  .handler(({ data }): Promise<CreateInvoiceResult> =>
    withErrorDetail("Facturación de venta", async () => {
      const session = await requireSession();
      const sale = await callConvex(session.convex, (convex) =>
        convex.query(api.sales.getInvoiceable, {
          saleId: data.saleId as Id<"sales">,
        }),
      );
      if (!sale) {
        throw new Error(
          "Ese ticket no admite una factura: ya fue facturado o tiene devoluciones.",
        );
      }
      const operation = {
        operationId: sale.pendingInvoice?.operationId ?? `invoice-sale:${sale._id}`,
        utcOffsetMinutes: data.utcOffsetMinutes,
      };
      const { invoiceClass, receptorCuit, receptorCondicionIVAId, receptorDoc } = data;
      return await underOperationClaim(
        session,
        operation.operationId,
        resultFromRecorded,
        (emit) =>
          emitSaleFactura(
            session,
            sale,
            { invoiceClass, receptorCuit, receptorCondicionIVAId, receptorDoc },
            operation,
            emit,
          ),
      );
    }),
  );

/* -------------------------------------------------------------------------
 * Returns.
 * ------------------------------------------------------------------------- */

/** Which ticket a return is about, as the register sends it. */
const returnRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("invoice"), id: z.string().min(1) }),
  z.object({ kind: z.literal("sale"), id: z.string().min(1) }),
]);

const createReturnSchema = z.object({
  ref: returnRefSchema,
  /** Units to give back per line of the ticket (0-based line index). */
  lines: z
    .array(
      z.object({
        line: z.number().int().min(0),
        quantity: quantitySchema,
      }),
    )
    .min(1, "Elegí al menos un producto para devolver"),
  /** Whether the returned units go back to stock (not when they came back damaged). */
  restock: z.boolean(),
  /** How the money goes back to the customer. */
  paymentMethod: paymentMethodSchema,
  /** Per-return idempotency key; a retry with the same key replays the result. */
  operationId: z.string().uuid(),
  utcOffsetMinutes: utcOffsetMinutesSchema,
});

export type ReturnRef = z.infer<typeof returnRefSchema>;

/** What `returns.getReturnable` answers (see convex/returns.ts). */
interface ReturnableTicket {
  createdAt: number;
  paymentMethod?: PaymentMethod;
  items: (Doc<"sales">["items"][number] & { returnedQuantity: number })[];
  invoice?: {
    environment: "production" | "homologacion";
    cuit: number;
    pointOfSale: number;
    voucherType: number;
    voucherNumber: number;
    receptorDocTipo?: number;
    receptorDocNro?: number;
    receptorCondicionIVAId?: number;
  };
}

export interface CreateReturnResult {
  /** When the return was recorded (ms); the printed ticket carries it. */
  createdAt: number;
  /** The lines given back with the money refunded for each, for the ticket. */
  items: { name: string; quantity: number; totalCents: number }[];
  /** The money given back, in integer cents. */
  totalCents: number;
  paymentMethod?: PaymentMethod;
  /** Whether the units went back to stock. */
  restocked: boolean;
  /**
   * For an invoiced ticket, the nota de crédito ARCA answered with. When it
   * was rejected nothing was recorded as returned (no stock, no rollups):
   * the errors say why and the return can be tried again.
   */
  creditNote?: CreateInvoiceResult;
}

/**
 * Gives back some (or all) of what a ticket sold. The units come from the
 * ticket's own lines, and what a line still has to give back is checked
 * against every earlier return of the same ticket, so nothing is ever
 * refunded twice; the refund is each line's charged total shared out per
 * unit (see priceReturn in @arca-sdk/core/invoice).
 *
 * A ticket without invoice gets a devolución: one Convex mutation records
 * it, restores the stock when the goods are fit for sale and takes the
 * amount out of the rollups. An invoiced ticket gets a nota de crédito of
 * its class (13 for a Factura C, 8 for a B, 3 for an A, 53 for an A con
 * leyenda) to the same receiver, referencing the invoice (CbtesAsoc), for
 * the refund with its IVA breakdown; recorded like any voucher, then stock
 * and rollups follow only if ARCA approved it. Idempotent on `operationId`
 * on both paths.
 *
 * An exchange is a return plus a new ticket: the register records this
 * return first and then the sale, with the refund in the payment method the
 * difference moves in (see Exchange in src/lib/returns.ts).
 */
export const createReturn = createServerFn({ method: "POST" })
  .validator(createReturnSchema)
  .handler(({ data }): Promise<CreateReturnResult> =>
    withErrorDetail("Registro de devolución", async () => {
      const session = await requireSession();
      const ref =
        data.ref.kind === "invoice"
          ? { kind: "invoice" as const, id: data.ref.id as Id<"invoices"> }
          : { kind: "sale" as const, id: data.ref.id as Id<"sales"> };

      if (ref.kind === "sale") {
        // Priced and checked inside the mutation, in one transaction with
        // the earlier returns of the same sale.
        const row = (await callConvex(session.convex, (convex) =>
          convex.mutation(api.returns.recordSaleReturn, {
            saleId: ref.id,
            createdAt: Date.now(),
            lines: data.lines,
            restock: data.restock,
            paymentMethod: data.paymentMethod,
            operationId: data.operationId,
            utcOffsetMinutes: data.utcOffsetMinutes,
          }),
        )) as Doc<"sales">;
        return devolucionResult(row);
      }

      return await underOperationClaim<CreateReturnResult>(
        session,
        data.operationId,
        returnOfCreditNote,
        async (emit) => {
          const config = await loadArcaConfig(session);
          const ticket = (await callConvex(session.convex, (convex) =>
            convex.query(api.returns.getReturnable, { ref }),
          )) as ReturnableTicket | null;
          if (!ticket || !ticket.invoice) {
            throw new Error("No se encontró la factura a devolver.");
          }
          const original = ticket.invoice;
          const invoiceClass = invoiceClassOfVoucherType(original.voucherType);
          if (!invoiceClass) {
            throw new Error(
              "Solo se puede emitir una nota de crédito sobre una Factura A, B o C.",
            );
          }
          if (
            original.environment !== config.environment ||
            original.cuit !== config.cuit
          ) {
            throw new Error(
              "La factura fue emitida con otra configuración (CUIT o entorno).",
            );
          }

          // Priced against what the ticket still has to give back as of
          // now; the same check runs again when the NC is recorded, so a
          // return raced by another one on the same ticket cannot give
          // back more than was sold.
          const priced = priceReturn(
            ticket.items,
            ticket.items.map((item) => item.returnedQuantity),
            data.lines,
          );
          return await emitCreditNote(
            session,
            config,
            {
              invoiceClass,
              // Same receiver as the invoice: the asoc must share it (rule 811).
              receptor: {
                docTipo: original.receptorDocTipo ?? DOC_TIPO_OTRO,
                docNro: original.receptorDocNro ?? 0,
                condicionIVAId:
                  original.receptorCondicionIVAId ?? CONSUMIDOR_FINAL,
              },
              items: returnedItems(ticket.items, priced.lines),
              reference: {
                kind: "factura",
                annulsId: ref.id,
                voucher: {
                  voucherType: original.voucherType,
                  pointOfSale: original.pointOfSale,
                  voucherNumber: original.voucherNumber,
                  createdAt: ticket.createdAt,
                },
              },
              restock: data.restock,
              paymentMethod: data.paymentMethod,
            },
            data,
            emit,
          );
        },
      );
    }),
  );

/** A devolución as recorded, as the register shows and prints it. */
function devolucionResult(row: Doc<"sales">): CreateReturnResult {
  return {
    createdAt: row.createdAt,
    items: row.items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      totalCents: item.totalCents ?? listLineTotalCents(item),
    })),
    totalCents: row.totalCents,
    paymentMethod: row.paymentMethod,
    restocked: row.restocked ?? false,
  };
}

/** A nota de crédito a previous attempt recorded, replayed as its return. */
function returnOfCreditNote(row: Doc<"invoices">): CreateReturnResult {
  const creditNote = resultFromRecorded(row);
  return {
    createdAt: row.createdAt,
    items: creditNote.items,
    totalCents: creditNote.totalCents,
    paymentMethod: row.paymentMethod,
    restocked: row.restocked ?? false,
    creditNote,
  };
}

/** A nota de crédito about to be emitted: what it gives back, to whom, and what it adjusts. */
interface CreditNoteDraft {
  invoiceClass: InvoiceClass;
  receptor: { docTipo: number; docNro: number; condicionIVAId: number };
  /** The lines given back, with what each refunds (`totalCents`). */
  items: NonNullable<Doc<"invoices">["items"]>;
  /**
   * The factura it credits (CbtesAsoc), or, for a return without its sale,
   * the period of sales it adjusts (PeriodoAsoc), as `YYYY-MM-DD` days.
   */
  reference:
    | {
        kind: "factura";
        annulsId: Id<"invoices">;
        voucher: NonNullable<VoucherRequest["asociado"]>;
      }
    | { kind: "period"; from: string; to: string };
  restock: boolean;
  paymentMethod?: PaymentMethod;
}

/**
 * Emits a nota de crédito under the claim `emit` belongs to and records
 * ARCA's answer: the refund with its IVA (one gross line per returned
 * line, at that line's rate), in its class's own numbering. Stock and
 * rollups follow in recordInvoice only if ARCA approved it.
 */
async function emitCreditNote(
  session: Awaited<ReturnType<typeof requireSession>>,
  config: Awaited<ReturnType<typeof loadArcaConfig>>,
  draft: CreditNoteDraft,
  operation: { operationId: string; utcOffsetMinutes: number },
  emit: ClaimedEmit,
): Promise<CreateReturnResult> {
  const client = getArcaClient(session, config);
  const { invoiceClass, receptor, items, reference } = draft;
  const amounts = computeInvoiceAmounts(
    items.map((item) => ({
      unitPriceCents: item.totalCents ?? listLineTotalCents(item),
      quantity: 1,
      ivaRateId: item.ivaRateId,
    })),
  );
  // The NC stays in its original's class chain (obs 806) and has its own
  // numbering per (PtoVta, CbteTipo).
  const outcome = await requestCae(
    client,
    config,
    {
      voucherType: CREDIT_NOTE_TYPE_BY_CLASS[invoiceClass],
      invoiceClass,
      receptor,
      amounts,
      asociado: reference.kind === "factura" ? reference.voucher : undefined,
      periodo:
        reference.kind === "period"
          ? { from: reference.from, to: reference.to }
          : undefined,
    },
    emit,
  );
  const { pointOfSale, voucherType, voucherNumber } = outcome.voucher;
  // A rejected NC restored nothing, and the row says so.
  const restocked = outcome.status === "approved" && draft.restock;

  const createdAt = Date.now();
  await callConvex(session.convex, (convex) =>
    convex.mutation(api.invoices.recordInvoice, {
      createdAt,
      environment: config.environment,
      cuit: config.cuit,
      pointOfSale,
      voucherType,
      voucherNumber,
      amount: amounts.totalCents / 100,
      currency: "PES",
      status: outcome.status,
      cae: outcome.cae,
      caeExpiration: outcome.caeExpiration,
      netAmount: amounts.netCents / 100,
      ivaAmount: amounts.ivaCents / 100,
      receptorDocTipo:
        receptor.docTipo === DOC_TIPO_OTRO ? undefined : receptor.docTipo,
      receptorDocNro:
        receptor.docTipo === DOC_TIPO_OTRO ? undefined : receptor.docNro,
      receptorCondicionIVAId: receptor.condicionIVAId,
      paymentMethod: draft.paymentMethod,
      items,
      observations:
        outcome.observations.length > 0 ? outcome.observations : undefined,
      errors: outcome.errors.length > 0 ? outcome.errors : undefined,
      operationId: operation.operationId,
      annulsId: reference.kind === "factura" ? reference.annulsId : undefined,
      periodoAsoc:
        reference.kind === "period"
          ? { from: reference.from, to: reference.to }
          : undefined,
      restocked,
      utcOffsetMinutes: operation.utcOffsetMinutes,
    }),
  );

  const printableItems = items.map(resultLine);
  return {
    createdAt,
    items: printableItems,
    totalCents: amounts.totalCents,
    paymentMethod: draft.paymentMethod,
    restocked,
    creditNote: {
      status: outcome.status,
      invoiceClass,
      voucherType,
      voucherNumber,
      pointOfSale,
      createdAt,
      receptorDocTipo: receptor.docTipo,
      receptorDocNro: receptor.docNro,
      receptorCondicionIVAId: receptor.condicionIVAId,
      items: printableItems,
      totalCents: amounts.totalCents,
      netCents: amounts.netCents,
      ivaCents: amounts.ivaCents,
      discountCents: 0,
      cae: outcome.cae,
      caeExpiration: outcome.caeExpiration,
      errors: outcome.errors,
      observations: outcome.observations,
      periodo:
        reference.kind === "period"
          ? { from: reference.from, to: reference.to }
          : undefined,
    },
  };
}

/* -------------------------------------------------------------------------
 * Returns without their sale.
 * ------------------------------------------------------------------------- */

/**
 * How far back the sales a nota de crédito without its factura adjusts go
 * (its PeriodoAsoc, up to today): the window the register searches a
 * product's sales in, beyond which a sale is found by its ticket.
 */
export const UNLINKED_RETURN_PERIOD_DAYS = 90;

const unlinkedReturnSchema = z.object({
  /** The products given back, by the code scanned, at the price agreed per unit. */
  items: z
    .array(
      z.object({
        barcode: z.string().trim().min(1),
        quantity: quantitySchema,
        unitPriceCents: z.number().int().positive().max(MAX_AMOUNT_CENTS),
      }),
    )
    .min(1, "Escaneá al menos un producto para devolver")
    .max(200),
  /** Whether the returned units go back to stock. */
  restock: z.boolean(),
  /** How the money goes back to the customer. */
  paymentMethod: paymentMethodSchema,
  /**
   * The nota de crédito's class and receiver; undefined records a
   * devolución sin factura instead.
   */
  creditNote: z
    .object({
      invoiceClass: z.enum(["A", "ALEY", "B", "C"]),
      receptorCuit: z.string().trim().optional(),
      receptorCondicionIVAId: z.number().int().optional(),
      receptorDoc: z.string().trim().optional(),
    })
    .optional(),
  /** Per-return idempotency key; a retry with the same key replays the result. */
  operationId: z.string().uuid(),
  utcOffsetMinutes: utcOffsetMinutesSchema,
});

export type UnlinkedReturnRequest = z.infer<typeof unlinkedReturnSchema>;

/**
 * The lines of a return without its sale, at the price agreed per unit,
 * which is never more than the product sells for today (its list price, or
 * a scale label's own amount): a return nobody can trace refunds at most
 * what the goods are worth now.
 */
async function priceUnlinkedReturn(
  session: Awaited<ReturnType<typeof requireSession>>,
  items: UnlinkedReturnRequest["items"],
): Promise<NonNullable<Doc<"invoices">["items"]>> {
  const lines = await resolveLines(
    session,
    items.map((item) => ({
      kind: "product" as const,
      barcode: item.barcode,
      quantity: item.quantity,
    })),
  );
  return lines.map((line, index) => {
    const agreed = items[index]!.unitPriceCents;
    if (agreed > line.unitPriceCents) {
      throw new Error(
        `${line.name} se devuelve a ${formatCents(line.unitPriceCents)} como mucho: es su precio de hoy.`,
      );
    }
    return {
      barcode: line.barcode,
      productBarcode: line.productBarcode,
      name: line.name,
      unitPriceCents: agreed,
      quantity: line.quantity,
      ivaRateId: line.ivaRateId,
      totalCents: agreed * line.quantity,
    };
  });
}

/**
 * Gives back goods whose sale nobody could find (no ticket, and the
 * register's search did not turn it up): only an admin may, at today's
 * price or less (see priceUnlinkedReturn). With `creditNote`, a nota de
 * crédito of that class and receiver that adjusts the last
 * UNLINKED_RETURN_PERIOD_DAYS of sales (PeriodoAsoc, which ARCA accepts in
 * place of the factura, error 10197); without, a devolución sin factura.
 * Either way the stock comes back when the goods are fit for sale and the
 * rollups lose the refund. Idempotent on `operationId`.
 *
 * The nota de crédito is refused while UNLINKED_CREDIT_NOTE_ENABLED is off.
 */
export const createUnlinkedReturn = createServerFn({ method: "POST" })
  .validator(unlinkedReturnSchema)
  .handler(({ data }): Promise<CreateReturnResult> =>
    withErrorDetail("Devolución sin comprobante", async () => {
      // Checked here too, before anything is asked of ARCA: recordInvoice
      // refuses the NC of a non-admin, but by then ARCA has authorized it.
      const { orgRole } = await auth();
      if (orgRole !== "org:admin") {
        throw new Error("Solo un administrador puede devolver sin comprobante.");
      }
      const choice = data.creditNote;
      if (choice && !UNLINKED_CREDIT_NOTE_ENABLED) {
        throw new Error(
          "Una devolución sin comprobante no sale como nota de crédito: registrala como devolución sin factura.",
        );
      }
      const session = await requireSession();
      // One key is one return, whichever kind it is asked as now: whatever
      // already went out under it is replayed (or waited for), never
      // recorded a second time as the other kind.
      const devolucion = (await callConvex(session.convex, (convex) =>
        convex.query(api.sales.getSaleByOperation, {
          operationId: data.operationId,
        }),
      )) as Doc<"sales"> | null;
      if (devolucion) return devolucionResult(devolucion);

      if (!choice) {
        const claimed = await callConvex(session.convex, (convex) =>
          convex.query(api.returns.creditNoteByOperation, {
            operationId: data.operationId,
          }),
        );
        if (claimed.state === "recorded") return returnOfCreditNote(claimed.invoice);
        if (claimed.state === "pending") {
          throw new Error(
            "Esta devolución ya se mandó como nota de crédito y ARCA no confirmó la respuesta. Reintentala como nota de crédito: se consulta antes de emitir otra.",
          );
        }
        const items = await priceUnlinkedReturn(session, data.items);
        const row = (await callConvex(session.convex, (convex) =>
          convex.mutation(api.returns.recordUnlinkedSaleReturn, {
            createdAt: Date.now(),
            items,
            restock: data.restock,
            paymentMethod: data.paymentMethod,
            operationId: data.operationId,
            utcOffsetMinutes: data.utcOffsetMinutes,
          }),
        )) as Doc<"sales">;
        return devolucionResult(row);
      }

      return await underOperationClaim<CreateReturnResult>(
        session,
        data.operationId,
        returnOfCreditNote,
        async (emit) => {
          const config = await loadArcaConfig(session);
          const allowedClasses = availableInvoiceClasses(
            config.issuerIvaCondition,
            config.facturaALeyenda,
          );
          if (!allowedClasses.includes(choice.invoiceClass)) {
            throw new Error(
              `Según la configuración del emisor no se puede emitir una nota de crédito ${choice.invoiceClass}.`,
            );
          }
          const items = await priceUnlinkedReturn(session, data.items);
          const to = isoDateInBuenosAires(Date.now());
          return await emitCreditNote(
            session,
            config,
            {
              invoiceClass: choice.invoiceClass,
              receptor: resolveReceptor(choice, config.cuit),
              items,
              reference: {
                kind: "period",
                from: shiftIsoDate(to, -UNLINKED_RETURN_PERIOD_DAYS),
                to,
              },
              restock: data.restock,
              paymentMethod: data.paymentMethod,
            },
            data,
            emit,
          );
        },
      );
    }),
  );
