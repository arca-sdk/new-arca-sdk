import { createArcaClientPool, type ArcaCredentials } from "@arca-sdk/core";
import { api } from "../../convex/_generated/api";
import type { StaffSession } from "./auth";
import { callConvex, type ArcaConfigRow } from "./convex";
import { decrypt } from "./crypto";
import { ConvexWsaaTicketCache } from "./ticket-cache";

/** A restaurant's configuration with the key material decrypted, ready to use. */
export interface ArcaConfig extends ArcaCredentials {
  pointOfSale: number;
  issuerIvaCondition: "monotributo" | "responsable_inscripto";
  /** RG 5477: class A is emitted as CbteTipo 51 "A con leyenda". */
  facturaALeyenda: boolean;
}

/**
 * Loads the restaurant's ARCA config from Convex and decrypts the certificate
 * and private key; throws when they haven't been set up yet.
 */
export async function loadArcaConfig(
  session: StaffSession,
): Promise<ArcaConfig> {
  const row = (await callConvex(session.convex, (client) =>
    client.query(api.config.getCredentials, {}),
  )) as ArcaConfigRow | null;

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

// Share WSAA logins per owner, keeping each request's Clerk token local.
const clients = createArcaClientPool();

export function getArcaClient(session: StaffSession, config: ArcaConfig) {
  return clients.arca(session.orgId, config, new ConvexWsaaTicketCache(session.convex));
}

export function getPadronClient(session: StaffSession, config: ArcaConfig) {
  return clients.padron(session.orgId, config, new ConvexWsaaTicketCache(session.convex));
}
