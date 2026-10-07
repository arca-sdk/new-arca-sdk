import { describeErrorChain } from "@arca-sdk/core";
import { ConvexHttpClient } from "convex/browser";
import { env } from "#/env";
import type { EncryptedValue } from "./crypto";

/**
 * Row types for the data the server reads from Convex. Kept in sync with
 * convex/schema.ts (the generated `api` object is untyped until the first
 * `npx convex dev` run, so these keep the server code strongly typed).
 */
export interface ArcaConfigRow {
  _id: string;
  _creationTime: number;
  orgId: string;
  cuit: number;
  environment: "production" | "homologacion";
  pointOfSale: number;
  /** Absent on rows saved before invoice classes existed → monotributo. */
  issuerIvaCondition?: "monotributo" | "responsable_inscripto";
  /** RG 1575/5477: Factura A authorized only under the retention regime. */
  facturaALeyenda?: boolean;
  certificatePem: EncryptedValue;
  privateKeyPem: EncryptedValue;
  privateKeyPassphrase?: EncryptedValue;
}

export interface WsaaTicketRow {
  _id: string;
  _creationTime: number;
  orgId: string;
  environment: "production" | "homologacion";
  service: string;
  certificateFingerprint: string;
  token: string;
  sign: string;
  generationTime: string;
  expirationTime: string;
}

function deploymentUrl(): string {
  return env.CONVEX_URL ?? env.VITE_CONVEX_URL;
}

/**
 * A Convex client bound to one user's Clerk token.
 *
 * Deliberately not memoized: `setAuth` mutates the client, so a shared
 * instance would let concurrent requests run under each other's identity.
 * `ConvexHttpClient` is a thin wrapper over `fetch`, so per-request instances
 * are cheap.
 */
export function createConvexClient(token: string): ConvexHttpClient {
  const client = new ConvexHttpClient(deploymentUrl());
  client.setAuth(token);
  return client;
}

/**
 * A Convex client without a user, for the online store: its buyers have no
 * session, so what it does on their behalf goes through the functions that
 * take STORE_SERVER_SECRET instead (convex/storeServer.ts) or through the
 * public storefront queries.
 */
export function createAnonymousConvexClient(): ConvexHttpClient {
  return new ConvexHttpClient(deploymentUrl());
}

/**
 * Runs a Convex query/mutation and, on failure, rethrows with the deployment
 * URL and the root cause — a plain "fetch failed" here almost always means
 * the deployment is unreachable or `npx convex dev` isn't running.
 */
export async function callConvex<T>(
  client: ConvexHttpClient,
  run: (client: ConvexHttpClient) => Promise<T>,
): Promise<T> {
  try {
    return await run(client);
  } catch (error) {
    throw new Error(
      `Convex (${deploymentUrl()}): ${describeErrorChain(error)}. Verificá que VITE_CONVEX_URL apunte a tu deployment y que \`npx convex dev\` esté corriendo.`,
      { cause: error },
    );
  }
}
