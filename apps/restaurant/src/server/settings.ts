import {
  ArcaAuthError,
  normalizeCuit,
  unreachableArcaError,
  type PadronPersonaResult,
} from "@arca-sdk/core";
import { describeErrorForUser } from "@arca-sdk/core/invoice";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import { getArcaClient, getPadronClient, loadArcaConfig } from "./arca";
import { requireCashierSession } from "./auth";
import { callConvex } from "./convex";
import { encrypt } from "./crypto";

/**
 * Server functions only forward `Error.message` to the browser, and native
 * fetch reports every network problem as a bare "fetch failed" — so log the
 * full error here and rethrow with the flattened cause chain in the message,
 * except for ARCA out of reach, which reads in Spanish (see
 * describeErrorForUser).
 */
export function withErrorDetail<T>(
  stage: string,
  run: () => Promise<T>,
): Promise<T> {
  return run().catch((error: unknown) => {
    console.error(`[${stage}]`, error);
    throw new Error(`${stage}: ${describeErrorForUser(error)}`, {
      cause: error,
    });
  });
}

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
    };

/**
 * Public view of the restaurant's configuration: everything except the
 * certificate and private key contents (the UI only needs to know whether they
 * are set). Cashier-only — waiters never deal with ARCA.
 */
export const getSettings = createServerFn({ method: "GET" }).handler(() =>
  withErrorDetail("Lectura de configuración", async () => {
    const session = await requireCashierSession();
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
});

export const saveSettings = createServerFn({ method: "POST" })
  .validator(saveSettingsSchema)
  .handler(({ data }) =>
    withErrorDetail("Guardado de configuración", async () => {
      const session = await requireCashierSession();
      await callConvex(session.convex, (client) =>
        client.mutation(api.config.saveConfig, {
          cuit: data.cuit,
          environment: data.environment,
          pointOfSale: data.pointOfSale,
          issuerIvaCondition: data.issuerIvaCondition,
          facturaALeyenda: data.facturaALeyenda,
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
      const session = await requireCashierSession();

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
        // A WSAA login ARCA turned down here almost always means the
        // certificate is not linked to the padrón service in ARCA's portal
        // (one that never reached ARCA says so on its own).
        if (error instanceof ArcaAuthError && !unreachableArcaError(error)) {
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

/** FEDummy: checks ARCA's application, database and auth servers. */
export const checkService = createServerFn({ method: "POST" }).handler(() =>
  withErrorDetail("Prueba de conexión", async () => {
    const session = await requireCashierSession();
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
