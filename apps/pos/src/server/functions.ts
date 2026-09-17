import {
  ArcaAuthError,
  describeErrorChain,
  normalizeCuit,
  type PadronPersonaResult,
} from "@arca-sdk/core";
import {
  availableInvoiceClasses,
  cartTotals,
  computeInvoiceAmounts,
  fecaeAmountFields,
  CONSUMIDOR_FINAL,
  DOC_TIPO_OTRO,
  finalLineTotalsCents,
  INVOICE_CLASS_BY_VOUCHER_TYPE,
  invoiceClassLabel,
  isValidIvaRateId,
  listLineTotalCents,
  PAYMENT_METHODS,
  resolveReceptor,
  VOUCHER_TYPE_BY_CLASS,
  type InvoiceClass,
  type PaymentMethod,
  type ProductDiscount,
  type Promotion,
} from "@arca-sdk/core/invoice";
import {
  MAX_AMOUNT_CENTS,
  MAX_UTC_OFFSET_MINUTES,
  todayInBuenosAires,
} from "@arca-sdk/core/format";
import { auth } from "@clerk/tanstack-react-start/server";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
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
  const invoiceClass = INVOICE_CLASS_BY_VOUCHER_TYPE[row.voucherType];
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
 * Issues a Factura C (voucher type 11) to an unidentified final consumer for
 * the ticket total. For catalog products the client only sends barcode +
 * quantity and the price comes from Convex, so the browser can't tamper with
 * the total; a custom line (not in the catalog) is the cashier's own price.
 *
 * WSFEv1 authorizes voucher totals, not line items — the item detail is
 * recorded alongside the invoice in Convex and belongs on the printed ticket.
 *
 * Idempotent on `operationId`: the key is claimed atomically in Convex before
 * WSFE is asked anything, so a concurrent request (or a retry while the
 * outcome is unknown) is refused instead of authorizing a second factura, and
 * a retry after a lost response gets the recorded factura back. Rejected
 * attempts are not replayed — a retry gets a fresh request.
 */
export const createInvoice = createServerFn({ method: "POST" })
  .validator(createInvoiceSchema)
  .handler(({ data }): Promise<CreateInvoiceResult> =>
    withErrorDetail("Creación de factura", async () => {
      const session = await requireSession();
      const claim = (await callConvex(session.convex, (convex) =>
        convex.mutation(api.invoices.claimOperation, {
          operationId: data.operationId,
        }),
      )) as InvoiceOperationClaim;
      if (claim.state === "recorded") return resultFromRecorded(claim.invoice);
      if (claim.state === "pending") {
        throw new Error(
          "Ya hay una emisión en curso o sin resultado registrado para este " +
            "ticket. Revisá los últimos comprobantes (o ARCA) antes de " +
            "reintentar; editar el ticket empieza una operación nueva.",
        );
      }

      // The claim is ours. `authorized` flips once FECAESolicitar answered:
      // before that, a failure releases the claim so a retry runs free; after
      // it, only recordInvoice may resolve the claim — if persisting fails,
      // the pending claim keeps blocking retries instead of double-emitting.
      let authorized = false;
      try {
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
        const amount = amounts.totalCents / 100;

        const last = await client.wsfe.FECompUltimoAutorizado({
          PtoVta: config.pointOfSale,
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
        const voucherNumber = (last.CbteNro ?? 0) + 1;

        const response = await client.wsfe.FECAESolicitar({
          FeCAEReq: {
            FeCabReq: {
              CantReg: 1,
              PtoVta: config.pointOfSale,
              CbteTipo: voucherType,
            },
            FeDetReq: {
              FECAEDetRequest: [
                {
                  Concepto: 1, // Productos
                  DocTipo: receptor.docTipo,
                  DocNro: receptor.docNro,
                  CbteDesde: voucherNumber,
                  CbteHasta: voucherNumber,
                  CbteFch: todayInBuenosAires(),
                  ...fecaeAmountFields(amounts, data.invoiceClass),
                  MonId: "PES",
                  MonCotiz: 1,
                  CondicionIVAReceptorId: receptor.condicionIVAId,
                },
              ],
            },
          },
        });
        // ARCA has answered: whatever happens next, don't release the claim.
        authorized = true;

        const detail = response.FeDetResp?.FECAEDetResponse?.[0];
        const errors = toMessages(response.Errors?.Err);
        const observations = toMessages(detail?.Observaciones?.Obs);

        const status: CreateInvoiceResult["status"] =
          detail?.Resultado === "A" ? "approved" : "rejected";
        const cae = detail?.CAE ? detail.CAE : undefined;
        const caeExpiration = detail?.CAEFchVto ? detail.CAEFchVto : undefined;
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
            amount,
            currency: "PES",
            status,
            cae,
            caeExpiration,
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
            observations: observations.length > 0 ? observations : undefined,
            errors: errors.length > 0 ? errors : undefined,
            operationId: data.operationId,
            utcOffsetMinutes: data.utcOffsetMinutes,
          }),
        );

        return {
          status,
          invoiceClass: data.invoiceClass,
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
          cae,
          caeExpiration,
          errors,
          observations,
        };
      } catch (error) {
        if (!authorized) {
          await callConvex(session.convex, (convex) =>
            convex.mutation(api.invoices.releaseOperation, {
              operationId: data.operationId,
            }),
          ).catch((releaseError: unknown) => {
            // The claim could not be freed; the original error still matters
            // more, and a later retry will surface the stuck claim clearly.
            console.error("[Liberación de operación]", releaseError);
          });
        }
        throw error;
      }
    }),
  );
