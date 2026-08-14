import { describeErrorChain } from "@arca-sdk/core";
import { ConvexHttpClient } from "convex/browser";
import { env } from "#/env";

/**
 * Row types for the data the server reads from Convex. Kept in sync with
 * convex/schema.ts (the generated `api` object is untyped until the first
 * `npx convex dev` run, so these keep the server code strongly typed).
 */
export interface ArcaConfigRow {
  _id: string;
  _creationTime: number;
  cuit: number;
  environment: "production" | "homologacion";
  pointOfSale: number;
  certificatePem: string;
  privateKeyPem: string;
  privateKeyPassphrase?: string;
}

export interface WsaaTicketRow {
  _id: string;
  _creationTime: number;
  environment: "production" | "homologacion";
  service: string;
  certificateFingerprint: string;
  token: string;
  sign: string;
  generationTime: string;
  expirationTime: string;
}

let client: ConvexHttpClient | undefined;

/** Server-side Convex client (HTTP, no websocket). */
export function getConvexClient(): ConvexHttpClient {
  if (!client) {
    client = new ConvexHttpClient(env.CONVEX_URL ?? env.VITE_CONVEX_URL);
  }
  return client;
}

/**
 * Runs a Convex query/mutation and, on failure, rethrows with the deployment
 * URL and the root cause — a plain "fetch failed" here almost always means
 * the deployment is unreachable or `npx convex dev` isn't running.
 */
export async function callConvex<T>(run: (client: ConvexHttpClient) => Promise<T>): Promise<T> {
  try {
    return await run(getConvexClient());
  } catch (error) {
    const url = env.CONVEX_URL ?? env.VITE_CONVEX_URL;
    throw new Error(
      `Convex (${url}): ${describeErrorChain(error)}. Verificá que VITE_CONVEX_URL apunte a tu deployment y que \`npx convex dev\` esté corriendo.`,
      { cause: error },
    );
  }
}
