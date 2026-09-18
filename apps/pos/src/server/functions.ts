import {
  ArcaAuthError,
  describeErrorChain,
  normalizeCuit,
  type ArcaClient,
  type PadronPersonaResult,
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
  MAX_AMOUNT_CENTS,
  MAX_UTC_OFFSET_MINUTES,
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
  /** The ticket lines with their final charged totals, for the printed ticket. */
  items: { name: string; quantity: number; totalCents: number }[];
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
}

function toMessages(
  entries: { Code: number; Msg?: string }[] | undefined,
): InvoiceDetailMessage[] {
  if (!entries) return [];
  return entries.map((entry) => ({ code: entry.Code, msg: entry.Msg ?? "" }));
}

/**
 * Whether the request carries a Clerk session. Used by the `_authed` layout to
 * decide, on the server during SSR and over RPC on client navigations, whether
 * to render or bounce to /sign-in.
 */
export const getAuthState = createServerFn({ method: "GET" }).handler(
  async () => {
    const { userId } = await auth();
    return { userId };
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
    };
  });
}

/** The `sales` row as returned by `recordSale`. */
interface SaleRow {
  createdAt: number;
  totalCents: number;
  globalDiscountPercent?: number;
  paymentMethod?: PaymentMethod;
  items: {
    name: string;
    unitPriceCents: number;
    quantity: number;
    totalCents?: number;
  }[];
}

export interface CreateSaleResult {
  /** Timestamp (ms) recorded in Convex; the ticket prints this date. */
  createdAt: number;
  /** The ticket lines with their final charged totals, for the printed ticket. */
  items: { name: string; quantity: number; totalCents: number }[];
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
      )) as SaleRow;

      const listCents = sale.items.reduce(
        (sum, item) => sum + listLineTotalCents(item),
        0,
      );
      return {
        createdAt: sale.createdAt,
        items: sale.items.map((item) => ({
          name: item.name,
          quantity: item.quantity,
          totalCents: item.totalCents ?? listLineTotalCents(item),
        })),
        totalCents: sale.totalCents,
        discountCents: listCents - sale.totalCents,
        globalDiscountPercent: sale.globalDiscountPercent,
        paymentMethod: sale.paymentMethod,
      };
    }),
  );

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

/** What claimOperation decided for this operation id (see convex/invoices.ts). */
type InvoiceOperationClaim =
  | { state: "claimed" }
  | { state: "pending" }
  | { state: "recorded"; invoice: Doc<"invoices"> };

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
    items: items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      totalCents: item.totalCents,
    })),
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
  };
}

/**
 * Runs an ARCA emission under its idempotency claim. The key is claimed
 * atomically in Convex before WSFE is asked anything, so a concurrent
 * request (or a retry while the outcome is unknown) is refused instead of
 * authorizing a second voucher, and a retry after a lost response gets the
 * recorded voucher back through `onRecorded`. Rejected attempts are not
 * replayed — a retry gets a fresh request.
 *
 * `run` receives `answered`, to call the moment FECAESolicitar has
 * responded: before that, a failure releases the claim so a retry runs
 * free; after it, only recordInvoice may resolve the claim — if persisting
 * fails, the pending claim keeps blocking retries instead of double-emitting.
 */
async function underOperationClaim<T>(
  session: Awaited<ReturnType<typeof requireSession>>,
  operationId: string,
  onRecorded: (row: Doc<"invoices">) => T,
  run: (answered: () => void) => Promise<T>,
): Promise<T> {
  const claim = (await callConvex(session.convex, (convex) =>
    convex.mutation(api.invoices.claimOperation, { operationId }),
  )) as InvoiceOperationClaim;
  if (claim.state === "recorded") return onRecorded(claim.invoice);
  if (claim.state === "pending") {
    throw new Error(
      "Ya hay una emisión en curso o sin resultado registrado para este " +
        "ticket. Revisá los últimos comprobantes (o ARCA) antes de " +
        "reintentar; editar el ticket empieza una operación nueva.",
    );
  }

  let authorized = false;
  try {
    return await run(() => {
      authorized = true;
    });
  } catch (error) {
    if (!authorized) {
      await callConvex(session.convex, (convex) =>
        convex.mutation(api.invoices.releaseOperation, { operationId }),
      ).catch((releaseError: unknown) => {
        // The claim could not be freed; the original error still matters
        // more, and a later retry will surface the stuck claim clearly.
        console.error("[Liberación de operación]", releaseError);
      });
    }
    throw error;
  }
}

/** The number the next voucher of this type takes at this point of sale. */
async function nextVoucherNumber(
  client: ArcaClient,
  pointOfSale: number,
  voucherType: number,
): Promise<number> {
  const last = await client.wsfe.FECompUltimoAutorizado({
    PtoVta: pointOfSale,
    CbteTipo: voucherType,
  });
  const lastErrors = toMessages(last.Errors?.Err);
  if (lastErrors.length > 0) {
    throw new Error(
      `FECompUltimoAutorizado falló: ${lastErrors
        .map((e) => `[${e.code}] ${e.msg}`)
        .join("; ")}`,
    );
  }
  return (last.CbteNro ?? 0) + 1;
}

/** One voucher as FECAESolicitar is asked for it. */
interface VoucherRequest {
  voucherType: number;
  voucherNumber: number;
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
}

/** What ARCA answered for one voucher. */
interface VoucherOutcome {
  status: CreateInvoiceResult["status"];
  cae?: string;
  caeExpiration?: string;
  errors: InvoiceDetailMessage[];
  observations: InvoiceDetailMessage[];
}

/**
 * Asks WSFE for the CAE of one voucher (a factura or a nota de crédito) at
 * the configured point of sale, in pesos, for products, and reads the
 * answer. `answered` is called as soon as the service has responded, before
 * the answer is read, for the claim's sake (see underOperationClaim).
 */
async function requestCae(
  client: ArcaClient,
  config: { pointOfSale: number; cuit: number },
  request: VoucherRequest,
  answered: () => void,
): Promise<VoucherOutcome> {
  const response = await client.wsfe.FECAESolicitar({
    FeCAEReq: {
      FeCabReq: {
        CantReg: 1,
        PtoVta: config.pointOfSale,
        CbteTipo: request.voucherType,
      },
      FeDetReq: {
        FECAEDetRequest: [
          {
            Concepto: 1, // Productos
            DocTipo: request.receptor.docTipo,
            DocNro: request.receptor.docNro,
            CbteDesde: request.voucherNumber,
            CbteHasta: request.voucherNumber,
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
            MonId: "PES",
            MonCotiz: 1,
            CondicionIVAReceptorId: request.receptor.condicionIVAId,
          },
        ],
      },
    },
  });
  // ARCA has answered: whatever happens next, don't release the claim.
  answered();

  const detail = response.FeDetResp?.FECAEDetResponse?.[0];
  return {
    status: detail?.Resultado === "A" ? "approved" : "rejected",
    cae: detail?.CAE ? detail.CAE : undefined,
    caeExpiration: detail?.CAEFchVto ? detail.CAEFchVto : undefined,
    errors: toMessages(response.Errors?.Err),
    observations: toMessages(detail?.Observaciones?.Obs),
  };
}

/**
 * Issues a Factura C (voucher type 11) to an unidentified final consumer for
 * the ticket total. For catalog products the client only sends barcode +
 * quantity and the price comes from Convex, so the browser can't tamper with
 * the total; a custom line (not in the catalog) is the cashier's own price.
 *
 * WSFEv1 authorizes voucher totals, not line items — the item detail is
 * recorded alongside the invoice in Convex and belongs on the printed ticket.
 *
 * Idempotent on `operationId` (see underOperationClaim).
 */
export const createInvoice = createServerFn({ method: "POST" })
  .validator(createInvoiceSchema)
  .handler(({ data }): Promise<CreateInvoiceResult> =>
    withErrorDetail("Creación de factura", async () => {
      const session = await requireSession();
      return await underOperationClaim(
        session,
        data.operationId,
        resultFromRecorded,
        async (answered) => {
          const config = await loadArcaConfig(session);
          const client = getArcaClient(session, config);

          const allowedClasses = availableInvoiceClasses(
            config.issuerIvaCondition,
            config.facturaALeyenda,
          );
          if (!allowedClasses.includes(data.invoiceClass)) {
            throw new Error(
              config.issuerIvaCondition === "monotributo"
                ? "Un Monotributista solo puede emitir Factura C."
                : `Según la configuración del emisor solo se puede emitir ${allowedClasses
                    .map((c) => invoiceClassLabel(VOUCHER_TYPE_BY_CLASS[c]))
                    .join(" o ")}.`,
            );
          }
          const voucherType = VOUCHER_TYPE_BY_CLASS[data.invoiceClass];
          const receptor = resolveReceptor(data, config.cuit);

          const lines = await resolveLines(session, data.items);
          const amounts = computeInvoiceAmounts(
            lines,
            data.globalDiscountPercent,
          );
          if (amounts.totalCents <= 0) {
            throw new Error("El total con descuentos debe ser mayor a cero.");
          }
          const listCents = lines.reduce(
            (sum, line) => sum + listLineTotalCents(line),
            0,
          );

          const voucherNumber = await nextVoucherNumber(
            client,
            config.pointOfSale,
            voucherType,
          );
          const outcome = await requestCae(
            client,
            config,
            {
              voucherType,
              voucherNumber,
              invoiceClass: data.invoiceClass,
              receptor,
              amounts,
            },
            answered,
          );

          const createdAt = Date.now();
          const lineTotals = finalLineTotalsCents(
            lines,
            data.globalDiscountPercent,
          );
          const recordedItems = lines.map((line, index) => ({
            ...line,
            totalCents: lineTotals[index]!,
          }));

          await callConvex(session.convex, (convex) =>
            convex.mutation(api.invoices.recordInvoice, {
              createdAt,
              environment: config.environment,
              cuit: config.cuit,
              pointOfSale: config.pointOfSale,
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
              globalDiscountPercent: data.globalDiscountPercent,
              paymentMethod: data.paymentMethod,
              items: recordedItems,
              observations:
                outcome.observations.length > 0 ? outcome.observations : undefined,
              errors: outcome.errors.length > 0 ? outcome.errors : undefined,
              operationId: data.operationId,
              utcOffsetMinutes: data.utcOffsetMinutes,
            }),
          );

          return {
            status: outcome.status,
            invoiceClass: data.invoiceClass,
            voucherType,
            voucherNumber,
            pointOfSale: config.pointOfSale,
            createdAt,
            receptorDocTipo: receptor.docTipo,
            receptorDocNro: receptor.docNro,
            receptorCondicionIVAId: receptor.condicionIVAId,
            items: recordedItems.map((item) => ({
              name: item.name,
              quantity: item.quantity,
              totalCents: item.totalCents,
            })),
            totalCents: amounts.totalCents,
            netCents: amounts.netCents,
            ivaCents: amounts.ivaCents,
            discountCents: listCents - amounts.totalCents,
            globalDiscountPercent: data.globalDiscountPercent,
            cae: outcome.cae,
            caeExpiration: outcome.caeExpiration,
            errors: outcome.errors,
            observations: outcome.observations,
          };
        },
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
 * An exchange is a return plus a new ticket: after the return the cashier
 * scans what the customer takes instead, as a sale of its own.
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

      return await underOperationClaim(
        session,
        data.operationId,
        (row) => {
          const creditNote = resultFromRecorded(row);
          return {
            createdAt: row.createdAt,
            items: creditNote.items,
            totalCents: creditNote.totalCents,
            paymentMethod: row.paymentMethod,
            restocked: row.restocked ?? false,
            creditNote,
          };
        },
        async (answered) => {
          const config = await loadArcaConfig(session);
          const client = getArcaClient(session, config);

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
          const items = returnedItems(ticket.items, priced.lines);
          // The NC's amounts are the refund with its IVA: one gross line
          // per returned line, at that line's rate.
          const amounts = computeInvoiceAmounts(
            items.map((item) => ({
              unitPriceCents: item.totalCents,
              quantity: 1,
              ivaRateId: item.ivaRateId,
            })),
          );
          // Same receiver as the invoice: the asoc must share it (rule 811).
          const receptor = {
            docTipo: original.receptorDocTipo ?? DOC_TIPO_OTRO,
            docNro: original.receptorDocNro ?? 0,
            condicionIVAId: original.receptorCondicionIVAId ?? CONSUMIDOR_FINAL,
          };
          // The NC stays in its original's class chain (obs 806) and has its
          // own numbering per (PtoVta, CbteTipo).
          const voucherType = CREDIT_NOTE_TYPE_BY_CLASS[invoiceClass];
          const voucherNumber = await nextVoucherNumber(
            client,
            config.pointOfSale,
            voucherType,
          );
          const outcome = await requestCae(
            client,
            config,
            {
              voucherType,
              voucherNumber,
              invoiceClass,
              receptor,
              amounts,
              asociado: {
                voucherType: original.voucherType,
                pointOfSale: original.pointOfSale,
                voucherNumber: original.voucherNumber,
                createdAt: ticket.createdAt,
              },
            },
            answered,
          );

          const createdAt = Date.now();
          await callConvex(session.convex, (convex) =>
            convex.mutation(api.invoices.recordInvoice, {
              createdAt,
              environment: config.environment,
              cuit: config.cuit,
              pointOfSale: config.pointOfSale,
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
              paymentMethod: data.paymentMethod,
              items,
              observations:
                outcome.observations.length > 0 ? outcome.observations : undefined,
              errors: outcome.errors.length > 0 ? outcome.errors : undefined,
              operationId: data.operationId,
              annulsId: ref.id,
              // A rejected NC restored nothing, and the row says so.
              restocked: outcome.status === "approved" && data.restock,
              utcOffsetMinutes: data.utcOffsetMinutes,
            }),
          );

          const printableItems = items.map((item) => ({
            name: item.name,
            quantity: item.quantity,
            totalCents: item.totalCents,
          }));
          return {
            createdAt,
            items: printableItems,
            totalCents: amounts.totalCents,
            paymentMethod: data.paymentMethod,
            restocked: outcome.status === "approved" && data.restock,
            creditNote: {
              status: outcome.status,
              invoiceClass,
              voucherType,
              voucherNumber,
              pointOfSale: config.pointOfSale,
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
            },
          };
        },
      );
    }),
  );
