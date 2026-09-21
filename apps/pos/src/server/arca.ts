import { createHash } from "node:crypto";
import {
  createArcaClient,
  createWsaaAuthProvider,
  PADRON_WSAA_SERVICE,
  PadronClient,
  resolveArcaEndpoints,
  type ArcaClient,
} from "@arca-sdk/core";
import { api } from "../../convex/_generated/api";
import type { UserSession } from "./auth";
import { callConvex, type ArcaConfigRow } from "./convex";
import { decrypt } from "./crypto";
import { ConvexWsaaTicketCache } from "./ticket-cache";

/** A user's configuration with the key material decrypted, ready to use. */
export interface ArcaConfig {
  cuit: number;
  environment: "production" | "homologacion";
  pointOfSale: number;
  issuerIvaCondition: "monotributo" | "responsable_inscripto";
  /** RG 5477: class A is emitted as CbteTipo 51 "A con leyenda". */
  facturaALeyenda: boolean;
  certificatePem: string;
  privateKeyPem: string;
  privateKeyPassphrase?: string;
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

interface CacheEntry {
  client: ArcaClient;
  ticketCache: ConvexWsaaTicketCache;
}

/**
 * How many users' clients to keep warm. Each entry only holds a WSAA ticket
 * and the certificate already stored in Convex, so this is bounded to keep
 * memory flat rather than for correctness.
 */
const MAX_CACHED_CLIENTS = 50;

/** Insertion-ordered, so the first key is the least recently used. */
const clients = new Map<string, CacheEntry>();

/**
 * Builds (and caches) the ARCA client for a business's config, keyed by the
 * business plus a digest of every credential-relevant field: a config change
 * (environment, certificate rotation, …) transparently creates a fresh client,
 * every cashier of the business shares it, and one business's request never
 * evicts another's — which matters because
 * dropping a client discards its in-memory WSAA ticket, and WSAA rejects a
 * second login while the previous ticket is still valid.
 */
export function getArcaClient(
  session: UserSession,
  config: ArcaConfig,
): ArcaClient {
  const key = createHash("sha256")
    .update(
      [
        session.orgId,
        config.environment,
        config.cuit,
        config.certificatePem,
        config.privateKeyPem,
        config.privateKeyPassphrase ?? "",
      ].join("\u0000"),
    )
    .digest("hex");

  const cached = clients.get(key);
  if (cached) {
    // Refresh LRU position and hand the cache this request's Convex token.
    clients.delete(key);
    clients.set(key, cached);
    cached.ticketCache.bind(session.convex);
    return cached.client;
  }

  const ticketCache = new ConvexWsaaTicketCache(session.convex);
  const client = createArcaClient({
    environment: config.environment,
    cuit: config.cuit,
    auth: createWsaaAuthProvider({
      environment: config.environment,
      service: "wsfe",
      certificate: config.certificatePem,
      privateKey: config.privateKeyPem,
      privateKeyPassphrase: config.privateKeyPassphrase,
      cache: ticketCache,
    }),
  });

  clients.set(key, { client, ticketCache });
  if (clients.size > MAX_CACHED_CLIENTS) {
    const oldest = clients.keys().next();
    if (!oldest.done) clients.delete(oldest.value);
  }

  return client;
}

interface PadronCacheEntry {
  client: PadronClient;
  ticketCache: ConvexWsaaTicketCache;
}

/** Insertion-ordered like `clients`, sharing the same bound. */
const padronClients = new Map<string, PadronCacheEntry>();

/**
 * Builds (and caches) the padrón (Constancia de Inscripción) client for
 * a business's config, keyed like getArcaClient. Memoization matters
 * here too: the WSAA single-flight guard lives inside the auth provider
 * instance, so a fresh provider per lookup would let two concurrent
 * cold-cache lookups race into a duplicate login that ARCA rejects.
 */
export function getPadronClient(
  session: UserSession,
  config: ArcaConfig,
): PadronClient {
  const key = createHash("sha256")
    .update(
      [
        session.orgId,
        config.environment,
        config.cuit,
        config.certificatePem,
        config.privateKeyPem,
        config.privateKeyPassphrase ?? "",
      ].join("\u0000"),
    )
    .digest("hex");

  const cached = padronClients.get(key);
  if (cached) {
    // Refresh LRU position and hand the cache this request's Convex token.
    padronClients.delete(key);
    padronClients.set(key, cached);
    cached.ticketCache.bind(session.convex);
    return cached.client;
  }

  const ticketCache = new ConvexWsaaTicketCache(session.convex);
  const client = new PadronClient({
    cuit: config.cuit,
    endpoint: resolveArcaEndpoints(config.environment).padron,
    auth: createWsaaAuthProvider({
      environment: config.environment,
      service: PADRON_WSAA_SERVICE,
      certificate: config.certificatePem,
      privateKey: config.privateKeyPem,
      privateKeyPassphrase: config.privateKeyPassphrase,
      cache: ticketCache,
    }),
  });

  padronClients.set(key, { client, ticketCache });
  if (padronClients.size > MAX_CACHED_CLIENTS) {
    const oldest = padronClients.keys().next();
    if (!oldest.done) padronClients.delete(oldest.value);
  }

  return client;
}
