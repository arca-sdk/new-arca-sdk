import { createArcaClientPool, type ArcaCredentials } from "@arca-sdk/core";
import { api } from "../../convex/_generated/api";
import type { UserSession } from "./auth";
import { callConvex, type ArcaConfigRow } from "./convex";
import { decrypt } from "./crypto";
import { ConvexWsaaTicketCache } from "./ticket-cache";

/** A user's configuration with the key material decrypted, ready to use. */
export interface ArcaConfig extends ArcaCredentials {
  pointOfSale: number;
  issuerIvaCondition: "monotributo" | "responsable_inscripto";
  /** RG 5477: class A is emitted as CbteTipo 51 "A con leyenda". */
  facturaALeyenda: boolean;
}

/**
 * Loads the caller's ARCA config from Convex and decrypts the certificate and
 * private key; throws when they haven't set it up yet.
 */
export async function loadArcaConfig(
  session: UserSession,
): Promise<ArcaConfig> {
  const row = (await callConvex(session.convex, (client) =>
    client.query(api.config.getCredentials, {}),
  )) as ArcaConfigRow | null;
  return decryptArcaConfig(row);
}

/** Also used with the encrypted credentials returned by the cart claim. */
export function decryptArcaConfig(row: ArcaConfigRow | null): ArcaConfig {
  if (!row) {
    throw new Error(
      "ARCA no está configurado todavía. Cargá el CUIT, el certificado y la clave privada en Configuración.",
    );
  }

  return {
    cuit: row.cuit,
    environment: row.environment,
    pointOfSale: row.pointOfSale,
    issuerIvaCondition: row.issuerIvaCondition ?? "monotributo",
    facturaALeyenda: row.facturaALeyenda ?? false,
    certificatePem: decrypt(row.certificatePem),
    privateKeyPem: decrypt(row.privateKeyPem),
    privateKeyPassphrase: row.privateKeyPassphrase
      ? decrypt(row.privateKeyPassphrase)
      : undefined,
  };
}

// WSFE closes the lookup connection. Prepare the next one while we wait
// for the voucher number. The CAE request still waits for the Convex write.
const clients = createArcaClientPool({ preconnectWsfe: true });

export const prepareWsfe = clients.prepareWsfe;

export function getArcaClient(
  session: UserSession,
  config: ArcaConfig,
  prepared?: ReturnType<typeof prepareWsfe>,
) {
  return (prepared ?? clients).arca(session.orgId, config, new ConvexWsaaTicketCache(session.convex));
}

// A draft must not keep the PEMs alive in the long-lived pool. Reuse only
// the tenant's WSAA tickets so the first invoice doesn't need a second login.
export function getSetupClients(session: UserSession, credentials: ArcaCredentials) {
  const preview = createArcaClientPool();
  const cache = new ConvexWsaaTicketCache(session.convex);
  return {
    padron: preview.padron(session.orgId, credentials, cache),
    wsfe: preview.arca(session.orgId, credentials, cache).wsfe,
  };
}
