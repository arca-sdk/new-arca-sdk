import {
  ArcaAuthError,
  describeErrorChain,
  normalizeCuit,
  type PadronPersonaResult,
} from "@arca-sdk/core";
import {
  availableInvoiceClasses,
  computeInvoiceAmounts,
  CONSUMIDOR_FINAL,
  CREDIT_NOTE_TYPE_BY_CLASS,
  DEFAULT_IVA_RATE_ID,
  DOC_TIPO_OTRO,
  INVOICE_CLASS_BY_VOUCHER_TYPE,
  invoiceClassLabel,
  resolveReceptor,
  VOUCHER_TYPE_BY_CLASS,
  type InvoiceClass,
} from "@arca-sdk/core/invoice";
import {
  MAX_AMOUNT_CENTS,
  todayInBuenosAires,
  yyyymmddInBuenosAires,
} from "@arca-sdk/core/format";
import type { PaymentInfo } from "@arca-sdk/payments/lib/terminal-payment";
import { auth } from "@clerk/tanstack-react-start/server";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import {
  getArcaClient,
  getPadronClient,
  loadArcaConfig,
  type ArcaConfig,
} from "./arca";
import { requireSession, type UserSession } from "./auth";
import { callConvex } from "./convex";
import { encrypt } from "./crypto";

/**
 * Server functions only forward `Error.message` to the browser, and native
 * fetch reports every network problem as a bare "fetch failed" — so log the
 * full error here and rethrow with the flattened cause chain in the message.
 */
export function withErrorDetail<T>(
  stage: string,
  run: () => Promise<T>,
): Promise<T> {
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
  /** CbteTipo as sent to WSFE (1 = A, 6 = B, 11 = C). */
  voucherType: number;
  voucherNumber: number;
  /** ImpTotal in integer ARS cents, as sent to WSFE. */
  totalCents: number;
  /** Receiver identification as sent to WSFE (99 / 0 when unidentified). */
  docTipo: number;
  docNro: number;
  /** CondicionIVAReceptorId as sent to WSFE. */
  condicionIVAId: number;
  /** ImpNeto in pesos; only set for A/B (C has no IVA breakdown). */
  netAmount?: number;
  /** ImpIVA in pesos; only set for A/B. */
  ivaAmount?: number;
  cae?: string;
  /** yyyymmdd */
  caeExpiration?: string;
  errors: InvoiceDetailMessage[];
  observations: InvoiceDetailMessage[];
  /** How the customer paid, when an integrated terminal charged the amount. */
  payment?: PaymentInfo;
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
  /** Optional on update: omit to keep the stored certificate. */
  certificatePem: z.string().trim().min(1).optional(),
  /** Optional on update: omit to keep the stored private key. */
  privateKeyPem: z.string().trim().min(1).optional(),
  privateKeyPassphrase: z.string().optional(),
  /** Emitter data printed on the thermal ticket header. */
  businessName: z.string().trim().min(1).max(80).optional(),
  businessAddress: z.string().trim().min(1).max(160).optional(),
  grossIncome: z.string().trim().min(1).max(40).optional(),
  activityStart: z.string().trim().min(1).max(20).optional(),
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

/**
 * Final amount in integer ARS cents, IVA included (for A/B the 21% net is
 * derived). Cents cross the wire instead of pesos so a two-decimal amount
 * can never be mangled by binary floating point on the way in.
 */
const amountCentsSchema = z
  .number()
  .int("El importe debe expresarse en centavos enteros")
  .positive("El importe debe ser mayor a cero")
  .max(MAX_AMOUNT_CENTS, "El importe supera el máximo permitido");

/** The amount and fiscal choices of a factura, shared by manual emission and terminal charges. */
export const invoiceRequestSchema = z.object({
  amountCents: amountCentsSchema,
  invoiceClass: z.enum(["A", "ALEY", "B", "C"]),
  /** Class-A family (A/ALEY): receiver CUIT (required). */
  receptorCuit: z.string().trim().optional(),
  /** Class-A family: receiver's IVA condition (defaults to Responsable Inscripto). */
  receptorCondicionIVAId: z.number().int().optional(),
  /** Factura B: optional DNI or CUIT (needed above the RG 4444 threshold). */
  receptorDoc: z.string().trim().optional(),
});

export type InvoiceRequest = z.infer<typeof invoiceRequestSchema>;

export const createInvoiceSchema = invoiceRequestSchema.extend({
  /** Per-submission idempotency key; a retry with the same key replays the result. */
  operationId: z.string().uuid(),
});

export type CreateInvoiceInput = z.input<typeof createInvoiceSchema>;

/** What claimOperation decided for this operation id (see convex/invoices.ts). */
type InvoiceOperationClaim =
  | { state: "claimed" }
  | { state: "pending" }
  | { state: "recorded"; invoice: Doc<"invoices"> };

/**
 * Rebuilds the createInvoice result from the row a previous attempt recorded,
 * so a replay describes exactly what ARCA authorized.
 */
function resultFromRecorded(row: Doc<"invoices">): CreateInvoiceResult {
  const invoiceClass = INVOICE_CLASS_BY_VOUCHER_TYPE[row.voucherType];
  if (!invoiceClass) {
    throw new Error(
      `La factura registrada tiene un tipo inesperado (${row.voucherType}).`,
    );
  }
  return {
    status: row.status,
    invoiceClass,
    voucherType: row.voucherType,
    voucherNumber: row.voucherNumber,
    totalCents: Math.round(row.amount * 100),
    docTipo: row.receptorDocTipo ?? DOC_TIPO_OTRO,
    docNro: row.receptorDocNro ?? 0,
    condicionIVAId: row.receptorCondicionIVAId ?? CONSUMIDOR_FINAL,
    netAmount: row.netAmount,
    ivaAmount: row.ivaAmount,
    cae: row.cae,
    caeExpiration: row.caeExpiration,
    errors: row.errors ?? [],
    observations: row.observations ?? [],
    payment: row.payment,
  };
}

/** The emission outcome plus the Convex row it was recorded in. */
export interface EmittedInvoice {
  result: CreateInvoiceResult;
  invoiceId: Id<"invoices">;
}

/**
 * Checks the requested class against the emitter's settings and returns its
 * CbteTipo. Runs before anything is sent to Mercado Pago or ARCA so a wrong
 * class fails fast.
 */
export function assertClassAllowed(
  config: ArcaConfig,
  invoiceClass: InvoiceClass,
): number {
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
  return VOUCHER_TYPE_BY_CLASS[invoiceClass];
}

/**
 * Runs `emit` under the idempotency claim of `operationId`: the key is
 * claimed atomically in Convex before WSFE is asked anything, so a concurrent
 * request (or a retry while the outcome is unknown) is refused instead of
 * authorizing a second factura, and a retry after a lost response gets the
 * recorded factura back. Rejected attempts are not replayed — a retry gets a
 * fresh request.
 *
 * `emit` must call `markAuthorized` the moment FECAESolicitar answers: before
 * that, a failure releases the claim so a retry runs free; after it, only
 * recordInvoice may resolve the claim — if persisting fails, the pending
 * claim keeps blocking retries instead of double-emitting.
 */
export async function withInvoiceOperation(
  session: UserSession,
  operationId: string,
  emit: (markAuthorized: () => void) => Promise<EmittedInvoice>,
): Promise<EmittedInvoice> {
  const claim = (await callConvex(session.convex, (convex) =>
    convex.mutation(api.invoices.claimOperation, { operationId }),
  )) as InvoiceOperationClaim;
  if (claim.state === "recorded") {
    return {
      result: resultFromRecorded(claim.invoice),
      invoiceId: claim.invoice._id,
    };
  }
  if (claim.state === "pending") {
    throw new Error(
      "Ya hay una emisión en curso o sin resultado registrado para este " +
        "importe. Revisá los últimos comprobantes (o ARCA) antes de " +
        "reintentar; cambiar el importe empieza una operación nueva.",
    );
  }

  let authorized = false;
  try {
    return await emit(() => {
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

/**
 * Asks WSFE for the next voucher number and a CAE for the requested amount,
 * records the outcome in Convex and returns the typed summary. Must run
 * inside withInvoiceOperation.
 *
 * The amount is gross (IVA included). For A/B the whole amount is treated as
 * carrying the standard 21% rate and the net/IVA split is derived with the
 * shared half-even arithmetic; for C there is no IVA breakdown and the Iva
 * array must not be sent (ARCA errors 1438/1443).
 *
 * `payment` is what an integrated terminal reported about how the customer
 * paid; WSFE does not carry it, so it only goes to the row and the ticket.
 */
export async function emitInvoice(
  session: UserSession,
  data: InvoiceRequest,
  operationId: string,
  markAuthorized: () => void,
  payment?: PaymentInfo,
): Promise<EmittedInvoice> {
  const config = await loadArcaConfig(session);
  const client = getArcaClient(session, config);

  const voucherType = assertClassAllowed(config, data.invoiceClass);
  const receptor = resolveReceptor(data, config.cuit);

  const amountCents = data.amountCents;
  const amount = amountCents / 100;
  // A single gross line at the standard rate; for C the helper returns the
  // whole amount as net with no buckets, matching the class's rules.
  const amounts = computeInvoiceAmounts(
    [{ unitPriceCents: amountCents, quantity: 1, ivaRateId: DEFAULT_IVA_RATE_ID }],
    data.invoiceClass,
  );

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
            ImpTotal: amount,
            ImpTotConc: 0,
            ImpNeto: amounts.netCents / 100,
            ImpOpEx: 0,
            ImpTrib: 0,
            // C: must be 0 and the Iva array must not be sent (1438/1443).
            // A/B: one AlicIva per rate, Importe = gross − net per bucket.
            ImpIVA: amounts.ivaCents / 100,
            ...(amounts.buckets.length > 0
              ? {
                  Iva: {
                    AlicIva: amounts.buckets.map((bucket) => ({
                      Id: bucket.id,
                      BaseImp: bucket.baseCents / 100,
                      Importe: bucket.importeCents / 100,
                    })),
                  },
                }
              : {}),
            MonId: "PES",
            MonCotiz: 1,
            CondicionIVAReceptorId: receptor.condicionIVAId,
          },
        ],
      },
    },
  });
  // ARCA has answered: whatever happens next, don't release the claim.
  markAuthorized();

  const detail = response.FeDetResp?.FECAEDetResponse?.[0];
  const errors = toMessages(response.Errors?.Err);
  const observations = toMessages(detail?.Observaciones?.Obs);

  const status: CreateInvoiceResult["status"] =
    detail?.Resultado === "A" ? "approved" : "rejected";
  const cae = detail?.CAE ? detail.CAE : undefined;
  const caeExpiration = detail?.CAEFchVto ? detail.CAEFchVto : undefined;

  const netAmount =
    data.invoiceClass === "C" ? undefined : amounts.netCents / 100;
  const ivaAmount =
    data.invoiceClass === "C" ? undefined : amounts.ivaCents / 100;

  const invoiceId = (await callConvex(session.convex, (convex) =>
    convex.mutation(api.invoices.recordInvoice, {
      createdAt: Date.now(),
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
      netAmount,
      ivaAmount,
      receptorDocTipo:
        receptor.docTipo === DOC_TIPO_OTRO ? undefined : receptor.docTipo,
      receptorDocNro:
        receptor.docTipo === DOC_TIPO_OTRO ? undefined : receptor.docNro,
      receptorCondicionIVAId: receptor.condicionIVAId,
      observations: observations.length > 0 ? observations : undefined,
      errors: errors.length > 0 ? errors : undefined,
      operationId,
      payment,
    }),
  )) as Id<"invoices">;

  return {
    invoiceId,
    result: {
      status,
      invoiceClass: data.invoiceClass,
      voucherType,
      voucherNumber,
      totalCents: amountCents,
      docTipo: receptor.docTipo,
      docNro: receptor.docNro,
      condicionIVAId: receptor.condicionIVAId,
      netAmount,
      ivaAmount,
      cae,
      caeExpiration,
      errors,
      observations,
      payment,
    },
  };
}

/**
 * Creates a Factura A, B or C for the typed amount: asks WSFE for the last
 * authorized voucher number, requests a CAE for the next one, records the
 * outcome in Convex and returns a typed summary (see emitInvoice).
 *
 * Idempotent on `operationId` (see withInvoiceOperation).
 */
export const createInvoice = createServerFn({ method: "POST" })
  .validator(createInvoiceSchema)
  .handler(({ data }): Promise<CreateInvoiceResult> =>
    withErrorDetail("Creación de factura", async () => {
      const session = await requireSession();
      const { result } = await withInvoiceOperation(
        session,
        data.operationId,
        (markAuthorized) =>
          emitInvoice(session, data, data.operationId, markAuthorized),
      );
      return result;
    }),
  );

export interface CreateSaleResult {
  /** Timestamp (ms) recorded in Convex; the ticket prints this date. */
  createdAt: number;
  totalCents: number;
}

/**
 * Records a sale that is not invoiced through ARCA (the fallback while WSFE
 * is unreachable). Only the amount is stored; the browser then prints the
 * non-fiscal ticket.
 */
export const createSale = createServerFn({ method: "POST" })
  .validator(z.object({ amountCents: amountCentsSchema }))
  .handler(({ data }): Promise<CreateSaleResult> =>
    withErrorDetail("Registro de venta", async () => {
      const session = await requireSession();
      const createdAt = Date.now();
      await callConvex(session.convex, (convex) =>
        convex.mutation(api.sales.recordSale, {
          createdAt,
          totalCents: data.amountCents,
        }),
      );
      return { createdAt, totalCents: data.amountCents };
    }),
  );

const createCreditNoteSchema = z.object({
  /** Convex id of the invoice to annul. */
  invoiceId: z.string().min(1),
});

/**
 * Emits a nota de crédito (CbteTipo 3/53/8/13) that annuls one approved
 * invoice in full: same receiver, same amounts and IVA breakdown, plus the
 * mandatory CbtesAsoc reference to the original (rule 1491). The NC stays in
 * its original's class chain (obs 806: an A con leyenda gets NC 53) and has
 * its own numbering per (PtoVta, CbteTipo), so correlativity is asked with the
 * NC type. Returns the same shape as `createInvoice` so the UI can reuse it.
 */
export const createCreditNote = createServerFn({ method: "POST" })
  .validator(createCreditNoteSchema)
  .handler(({ data }): Promise<CreateInvoiceResult> =>
    withErrorDetail("Creación de nota de crédito", async () => {
      const session = await requireSession();
      const config = await loadArcaConfig(session);
      const client = getArcaClient(session, config);

      const found = await callConvex(session.convex, (convex) =>
        convex.query(api.invoices.getInvoice, {
          id: data.invoiceId as Id<"invoices">,
        }),
      );
      if (!found) throw new Error("No se encontró la factura a anular.");
      const original = found.invoice;
      if (original.status !== "approved") {
        throw new Error("Solo se puede anular una factura aprobada.");
      }
      const invoiceClass = INVOICE_CLASS_BY_VOUCHER_TYPE[original.voucherType];
      if (!invoiceClass) {
        throw new Error(
          "Solo se puede emitir una nota de crédito sobre una Factura A, B o C.",
        );
      }
      if (found.creditNoteId !== null) {
        throw new Error("La factura ya tiene una nota de crédito aprobada.");
      }
      if (
        original.environment !== config.environment ||
        original.cuit !== config.cuit
      ) {
        throw new Error(
          "La factura fue emitida con otra configuración (CUIT o entorno).",
        );
      }

      // The NC's type must match the original's class (3 = NC A, 53 = NC A
      // con leyenda, 8 = B, 13 = C).
      const voucherType = CREDIT_NOTE_TYPE_BY_CLASS[invoiceClass];
      // Reconstruct exactly what createInvoice sent for the original: one
      // gross line at 21% for the A family and B, the whole amount as net for C.
      const amountCents = Math.round(original.amount * 100);
      const amounts = computeInvoiceAmounts(
        [{ unitPriceCents: amountCents, quantity: 1, ivaRateId: DEFAULT_IVA_RATE_ID }],
        invoiceClass,
      );
      // Same receiver as the original: the asoc must share it (rule 811).
      const docTipo = original.receptorDocTipo ?? DOC_TIPO_OTRO;
      const docNro = original.receptorDocNro ?? 0;
      const condicionIVAId = original.receptorCondicionIVAId ?? 5;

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
                DocTipo: docTipo,
                DocNro: docNro,
                CbteDesde: voucherNumber,
                CbteHasta: voucherNumber,
                CbteFch: todayInBuenosAires(),
                ImpTotal: original.amount,
                ImpTotConc: 0,
                ImpNeto: amounts.netCents / 100,
                ImpOpEx: 0,
                ImpTrib: 0,
                ImpIVA: amounts.ivaCents / 100,
                ...(amounts.buckets.length > 0
                  ? {
                      Iva: {
                        AlicIva: amounts.buckets.map((bucket) => ({
                          Id: bucket.id,
                          BaseImp: bucket.baseCents / 100,
                          Importe: bucket.importeCents / 100,
                        })),
                      },
                    }
                  : {}),
                // Mandatory for ND/NC (rule 1491): the annulled invoice.
                CbtesAsoc: {
                  CbteAsoc: [
                    {
                      Tipo: original.voucherType,
                      PtoVta: original.pointOfSale,
                      Nro: original.voucherNumber,
                      Cuit: String(config.cuit),
                      CbteFch: yyyymmddInBuenosAires(original.createdAt),
                    },
                  ],
                },
                MonId: "PES",
                MonCotiz: 1,
                CondicionIVAReceptorId: condicionIVAId,
              },
            ],
          },
        },
      });

      const detail = response.FeDetResp?.FECAEDetResponse?.[0];
      const errors = toMessages(response.Errors?.Err);
      const observations = toMessages(detail?.Observaciones?.Obs);

      const status: CreateInvoiceResult["status"] =
        detail?.Resultado === "A" ? "approved" : "rejected";
      const cae = detail?.CAE ? detail.CAE : undefined;
      const caeExpiration = detail?.CAEFchVto ? detail.CAEFchVto : undefined;

      const netAmount =
        invoiceClass === "C" ? undefined : amounts.netCents / 100;
      const ivaAmount =
        invoiceClass === "C" ? undefined : amounts.ivaCents / 100;

      await callConvex(session.convex, (convex) =>
        convex.mutation(api.invoices.recordInvoice, {
          createdAt: Date.now(),
          environment: config.environment,
          cuit: config.cuit,
          pointOfSale: config.pointOfSale,
          voucherType,
          voucherNumber,
          amount: original.amount,
          currency: "PES",
          status,
          cae,
          caeExpiration,
          netAmount,
          ivaAmount,
          receptorDocTipo: docTipo === DOC_TIPO_OTRO ? undefined : docTipo,
          receptorDocNro: docTipo === DOC_TIPO_OTRO ? undefined : docNro,
          receptorCondicionIVAId: condicionIVAId,
          observations: observations.length > 0 ? observations : undefined,
          errors: errors.length > 0 ? errors : undefined,
          annulsId: original._id,
        }),
      );

      return {
        status,
        invoiceClass,
        voucherType,
        voucherNumber,
        totalCents: Math.round(original.amount * 100),
        docTipo,
        docNro,
        condicionIVAId,
        netAmount,
        ivaAmount,
        cae,
        caeExpiration,
        errors,
        observations,
      };
    }),
  );
