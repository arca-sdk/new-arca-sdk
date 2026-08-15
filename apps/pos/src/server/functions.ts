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
  pointOfSale: number;
  totalCents: number;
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
    const { userId, getToken } = await auth();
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

/** Product row as stored in Convex (see convex/schema.ts). */
interface ProductRow {
  _id: string;
  barcode: string;
  name: string;
  unitPriceCents: number;
}

const createInvoiceSchema = z.object({
  items: z
    .array(
      z.object({
        barcode: z.string().trim().min(1),
        quantity: z.number().int().positive().max(9_999),
      }),
    )
    .min(1, "El ticket está vacío"),
});

/**
 * Issues a Factura C (voucher type 11) to an unidentified final consumer for
 * the ticket total. The client only sends barcode + quantity; prices come from
 * the caller's catalog in Convex, so the browser can't tamper with the total.
 *
 * WSFEv1 authorizes voucher totals, not line items — the item detail is
 * recorded alongside the invoice in Convex and belongs on the printed ticket.
 */
export const createInvoice = createServerFn({ method: "POST" })
  .validator(createInvoiceSchema)
  .handler(({ data }): Promise<CreateInvoiceResult> =>
    withErrorDetail("Creación de factura", async () => {
      const session = await requireSession();
      const config = await loadArcaConfig(session);
      const client = getArcaClient(session, config);

      const catalog = (await callConvex(session.convex, (convex) =>
        convex.query(api.products.listProducts, {}),
      )) as ProductRow[];
      const byBarcode = new Map(catalog.map((p) => [p.barcode, p]));

      const lines = data.items.map((item) => {
        const product = byBarcode.get(item.barcode);
        if (!product) {
          throw new Error(
            `El código ${item.barcode} ya no está en el catálogo.`,
          );
        }
        return {
          barcode: product.barcode,
          name: product.name,
          unitPriceCents: product.unitPriceCents,
          quantity: item.quantity,
        };
      });
      const totalCents = lines.reduce(
        (sum, line) => sum + line.unitPriceCents * line.quantity,
        0,
      );
      const amount = totalCents / 100;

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
          items: lines,
          observations: observations.length > 0 ? observations : undefined,
          errors: errors.length > 0 ? errors : undefined,
        }),
      );

      return {
        status,
        voucherNumber,
        pointOfSale: config.pointOfSale,
        totalCents,
        cae,
        caeExpiration,
        errors,
        observations,
      };
    }),
  );
