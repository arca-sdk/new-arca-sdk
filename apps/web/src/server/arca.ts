import {
  createArcaClient,
  createWsaaAuthProvider,
  type ArcaClient,
} from "@arca-sdk/core";
import { api } from "../../convex/_generated/api";
import { callConvex, type ArcaConfigRow } from "./convex";
import { ConvexWsaaTicketCache } from "./ticket-cache";

/** Loads the singleton ARCA config from Convex; throws when not set up yet. */
export async function loadArcaConfig(): Promise<ArcaConfigRow> {
  const config = (await callConvex((client) =>
    client.query(api.config.getConfig, {}),
  )) as ArcaConfigRow | null;
  if (!config) {
    throw new Error(
      "ARCA no está configurado todavía. Cargá el CUIT, el certificado y la clave privada en Configuración.",
    );
  }
  return config;
}

let memo: { key: string; client: ArcaClient } | undefined;

/**
 * Builds (and memoizes) the ARCA client for the given config. Memoization is
 * keyed by every credential-relevant field so the auth provider's in-memory
 * WSAA ticket survives across requests, while a config change (environment,
 * certificate rotation, etc.) transparently creates a fresh client.
 */
export function getArcaClient(config: ArcaConfigRow): ArcaClient {
  const key = [
    config.environment,
    config.cuit,
    config.certificatePem,
    config.privateKeyPem,
    config.privateKeyPassphrase ?? "",
  ].join("\u0000");

  if (memo?.key === key) return memo.client;

  const client = createArcaClient({
    environment: config.environment,
    cuit: config.cuit,
    auth: createWsaaAuthProvider({
      environment: config.environment,
      service: "wsfe",
      certificate: config.certificatePem,
      privateKey: config.privateKeyPem,
      privateKeyPassphrase: config.privateKeyPassphrase,
      cache: new ConvexWsaaTicketCache(),
    }),
  });

  memo = { key, client };
  return client;
}
