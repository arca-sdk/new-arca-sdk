import { describeErrorChain } from "@arca-sdk/core";
import { auth } from "@clerk/tanstack-react-start/server";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import { getArcaClient, loadArcaConfig } from "./arca";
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

/** Factura C. */
const VOUCHER_TYPE = 11;
/** DocTipo 99 = "Sin identificar" (consumidor final without a document). */
const DOC_TIPO_OTRO = 99;
/** CondicionIVAReceptorId 5 = Consumidor Final. */
const IVA_RECEPTOR_CONSUMIDOR_FINAL = 5;

export interface InvoiceDetailMessage {
  code: number;
  msg: string;
}

export interface CreateInvoiceResult {
  status: "approved" | "rejected";
  voucherNumber: number;
  cae?: string;
  /** yyyymmdd */
  caeExpiration?: string;
  errors: InvoiceDetailMessage[];
  observations: InvoiceDetailMessage[];
}

/** Today's date as yyyymmdd in the Buenos Aires timezone. */
function todayInBuenosAires(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(new Date())
    .replaceAll("-", "");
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
    const { userId, getToken } = await auth()
    const token = await getToken();
    return { userId, token };
  },
);

export type SettingsView =
  | { configured: false }
  | {
      configured: true;
      cuit: number;
      environment: "production" | "homologacion";
      pointOfSale: number;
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

const createInvoiceSchema = z.object({
  amount: z
    .number()
    .positive("El importe debe ser mayor a cero")
    .max(9_999_999_999.99)
    .refine(
      (value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6,
      "El importe admite hasta 2 decimales",
    ),
});

/**
 * Creates a Factura C (voucher type 11) to an unidentified final consumer:
 * asks WSFE for the last authorized voucher number, requests a CAE for the
 * next one, records the outcome in Convex and returns a typed summary.
 */
export const createInvoice = createServerFn({ method: "POST" })
  .validator(createInvoiceSchema)
  .handler(({ data }): Promise<CreateInvoiceResult> =>
    withErrorDetail("Creación de factura", async () => {
      const session = await requireSession();
      const config = await loadArcaConfig(session);
      const client = getArcaClient(session, config);
      const amount = Math.round(data.amount * 100) / 100;

      const last = await client.wsfe.FECompUltimoAutorizado({
        PtoVta: config.pointOfSale,
        CbteTipo: VOUCHER_TYPE,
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
            CbteTipo: VOUCHER_TYPE,
          },
          FeDetReq: {
            FECAEDetRequest: [
              {
                Concepto: 1, // Productos
                DocTipo: DOC_TIPO_OTRO,
                DocNro: 0,
                CbteDesde: voucherNumber,
                CbteHasta: voucherNumber,
                CbteFch: todayInBuenosAires(),
                ImpTotal: amount,
                ImpTotConc: 0,
                ImpNeto: amount,
                ImpOpEx: 0,
                ImpTrib: 0,
                ImpIVA: 0, // Factura C: no VAT breakdown
                MonId: "PES",
                MonCotiz: 1,
                CondicionIVAReceptorId: IVA_RECEPTOR_CONSUMIDOR_FINAL,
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

      await callConvex(session.convex, (convex) =>
        convex.mutation(api.invoices.recordInvoice, {
          createdAt: Date.now(),
          environment: config.environment,
          cuit: config.cuit,
          pointOfSale: config.pointOfSale,
          voucherType: VOUCHER_TYPE,
          voucherNumber,
          amount,
          currency: "PES",
          status,
          cae,
          caeExpiration,
          observations: observations.length > 0 ? observations : undefined,
          errors: errors.length > 0 ? errors : undefined,
        }),
      );

      return { status, voucherNumber, cae, caeExpiration, errors, observations };
    }),
  );
