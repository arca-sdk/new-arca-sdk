import {
  ArcaAuthError,
  describeErrorChain,
  normalizeCuit,
  underEmissionClaim,
  type ClaimedEmit,
  type EmissionClaimStore,
  type PadronPersonaResult,
} from "@arca-sdk/core";
import {
  availableInvoiceClasses,
  computeInvoiceAmounts,
  fecaeAmountFields,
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
  /** Net (IVA excluded) in pesos, discriminated on every class. */
  netAmount?: number;
  /** IVA contained in the total, in pesos, discriminated on every class. */
  ivaAmount?: number;
  cae?: string;
  /** yyyymmdd */
  caeExpiration?: string;
  errors: InvoiceDetailMessage[];
  observations: InvoiceDetailMessage[];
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

/**
 * The browser's timezone as minutes to add to UTC (see
 * localUtcOffsetMinutes). Decides which day and hour the receipt counts
 * toward in the sales rollups, so it comes from the browser, whose clock the
 * user lives by, not from the server's. Optional because a page loaded
 * before it existed does not send it; Convex then counts in Argentina's.
 */
const utcOffsetMinutesSchema = z
  .number()
  .int()
  .min(-MAX_UTC_OFFSET_MINUTES)
  .max(MAX_UTC_OFFSET_MINUTES)
  .optional();

const createInvoiceSchema = z.object({
  amountCents: amountCentsSchema,
  invoiceClass: z.enum(["A", "ALEY", "B", "C"]),
  /** Per-submission idempotency key; a retry with the same key replays the result. */
  operationId: z.string().uuid(),
  /** Class-A family (A/ALEY): receiver CUIT (required). */
  receptorCuit: z.string().trim().optional(),
  /** Class-A family: receiver's IVA condition (defaults to Responsable Inscripto). */
  receptorCondicionIVAId: z.number().int().optional(),
  /** Factura B: optional DNI or CUIT (needed above the RG 4444 threshold). */
  receptorDoc: z.string().trim().optional(),
  utcOffsetMinutes: utcOffsetMinutesSchema,
});

export type CreateInvoiceInput = z.input<typeof createInvoiceSchema>;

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
 * voucher and the retry looks it up before asking for another — the same
 * operation is never authorized twice. A failure before anything was sent
 * frees the claim; once ARCA answered, only recordInvoice may resolve it —
 * if persisting fails, the claim stays pending until a retry reconciles it.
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
      "comprobante. Esperá unos minutos y reintentá sin cambiar los datos: se consulta a ARCA " +
      "antes de emitir de nuevo.",
    ambiguous:
      "No se pudo confirmar si ARCA autorizó el comprobante. Reintentá " +
      "sin cambiar los datos: se consulta a ARCA antes de emitir de nuevo, así no se " +
      "duplica.",
  });
}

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
  };
}

/**
 * Creates a Factura A, B or C for the typed amount: asks WSFE for the last
 * authorized voucher number, requests a CAE for the next one, records the
 * outcome in Convex and returns a typed summary.
 *
 * The amount is gross (IVA included). For A/B the whole amount is treated as
 * carrying the standard 21% rate and the net/IVA split is derived with the
 * shared half-even arithmetic; for C there is no IVA breakdown and the Iva
 * array must not be sent (ARCA errors 1438/1443).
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
        async (emit) => {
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
          const receptor = resolveReceptor(data, config.cuit);

          const amountCents = data.amountCents;
          const amount = amountCents / 100;
          // A single gross line at the standard rate.
          const amounts = computeInvoiceAmounts([
            { unitPriceCents: amountCents, quantity: 1, ivaRateId: DEFAULT_IVA_RATE_ID },
          ]);

          const emission = await emit(client.wsfe, {
            pointOfSale: config.pointOfSale,
            voucherType: VOUCHER_TYPE_BY_CLASS[data.invoiceClass],
            detail: {
              Concepto: 1, // Productos
              DocTipo: receptor.docTipo,
              DocNro: receptor.docNro,
              CbteFch: todayInBuenosAires(),
              ...fecaeAmountFields(amounts, data.invoiceClass),
              MonId: "PES",
              MonCotiz: 1,
              CondicionIVAReceptorId: receptor.condicionIVAId,
            },
          });
          // The voucher ARCA answered about: a reconciled retry gets back
          // the one its first attempt requested.
          const { pointOfSale, voucherType, voucherNumber } = emission.voucher;
          const { status, cae, caeExpiration, errors, observations } = emission;

          const netAmount = amounts.netCents / 100;
          const ivaAmount = amounts.ivaCents / 100;

          await callConvex(session.convex, (convex) =>
            convex.mutation(api.invoices.recordInvoice, {
              createdAt: Date.now(),
              environment: config.environment,
              cuit: config.cuit,
              pointOfSale,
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
              operationId: data.operationId,
              utcOffsetMinutes: data.utcOffsetMinutes,
            }),
          );

          return {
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
          };
        },
      );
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
 *
 * Idempotent on `operationId`: a retry after a lost response gets the sale
 * recorded by the first attempt back instead of a second row.
 */
export const createSale = createServerFn({ method: "POST" })
  .validator(
    z.object({
      amountCents: amountCentsSchema,
      /** Per-submission idempotency key; a retry with the same key replays the result. */
      operationId: z.string().uuid(),
      utcOffsetMinutes: utcOffsetMinutesSchema,
    }),
  )
  .handler(({ data }): Promise<CreateSaleResult> =>
    withErrorDetail("Registro de venta", async () => {
      const session = await requireSession();
      // On a replay this is the sale recorded by the first attempt, so the
      // result (and the ticket) describe what was actually stored.
      const sale = (await callConvex(session.convex, (convex) =>
        convex.mutation(api.sales.recordSale, {
          createdAt: Date.now(),
          totalCents: data.amountCents,
          operationId: data.operationId,
          utcOffsetMinutes: data.utcOffsetMinutes,
        }),
      )) as Doc<"sales">;
      return { createdAt: sale.createdAt, totalCents: sale.totalCents };
    }),
  );

const createCreditNoteSchema = z.object({
  /** Convex id of the invoice to annul. */
  invoiceId: z.string().min(1),
  utcOffsetMinutes: utcOffsetMinutesSchema,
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
      const creditNoteType = CREDIT_NOTE_TYPE_BY_CLASS[invoiceClass];
      // Reconstruct exactly what createInvoice sent for the original: one
      // gross line at 21%.
      const amountCents = Math.round(original.amount * 100);
      const amounts = computeInvoiceAmounts([
        { unitPriceCents: amountCents, quantity: 1, ivaRateId: DEFAULT_IVA_RATE_ID },
      ]);
      // Same receiver as the original: the asoc must share it (rule 811).
      const docTipo = original.receptorDocTipo ?? DOC_TIPO_OTRO;
      const docNro = original.receptorDocNro ?? 0;
      const condicionIVAId = original.receptorCondicionIVAId ?? 5;

      // One NC per invoice, so the invoice is the idempotency key: a retry
      // whose first attempt never learned ARCA's answer reconciles that
      // voucher instead of crediting the invoice twice.
      return await underOperationClaim(
        session,
        `credit-note:${original._id}`,
        () => {
          throw new Error("La factura ya tiene una nota de crédito aprobada.");
        },
        async (emit) => {
          const emission = await emit(client.wsfe, {
            pointOfSale: config.pointOfSale,
            voucherType: creditNoteType,
            detail: {
              Concepto: 1, // Productos
              DocTipo: docTipo,
              DocNro: docNro,
              CbteFch: todayInBuenosAires(),
              ...fecaeAmountFields(amounts, invoiceClass),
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
          });
          const { pointOfSale, voucherType, voucherNumber } = emission.voucher;
          const { status, cae, caeExpiration, errors, observations } = emission;

          const netAmount = amounts.netCents / 100;
          const ivaAmount = amounts.ivaCents / 100;

          await callConvex(session.convex, (convex) =>
            convex.mutation(api.invoices.recordInvoice, {
              createdAt: Date.now(),
              environment: config.environment,
              cuit: config.cuit,
              pointOfSale,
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
              operationId: `credit-note:${original._id}`,
              utcOffsetMinutes: data.utcOffsetMinutes,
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
        },
      );
    }),
  );
