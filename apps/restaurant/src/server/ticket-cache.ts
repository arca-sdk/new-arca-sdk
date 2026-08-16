import type {
  CachedWsaaTicket,
  WsaaTicketCache,
  WsaaTicketCacheKey,
} from "@arca-sdk/core";
import type { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api";
import { callConvex, type WsaaTicketRow } from "./convex";

/**
 * WSAA ticket cache backed by the Convex `wsaaTickets` table, so login
 * tickets survive server restarts/redeploys. The SDK's auth provider layers
 * its own in-memory single-flight cache on top of this.
 *
 * Rows are scoped to the restaurant (org) by the Convex functions themselves,
 * using the identity carried by `client` — the cache key stays purely about
 * the certificate.
 *
 * The client is swappable because the owning `ArcaClient` outlives the request
 * that created it (see getArcaClient) while Clerk tokens are short-lived: each
 * request rebinds its own freshly authenticated client.
 */
export class ConvexWsaaTicketCache implements WsaaTicketCache {
  constructor(private client: ConvexHttpClient) {}

  /** Points the cache at the current request's authenticated client. */
  bind(client: ConvexHttpClient): void {
    this.client = client;
  }

  async get(key: WsaaTicketCacheKey): Promise<CachedWsaaTicket | undefined> {
    const row = (await callConvex(this.client, (client) =>
      client.query(api.tickets.getTicket, {
        environment: key.environment,
        service: key.service,
        certificateFingerprint: key.certificateFingerprint,
      }),
    )) as WsaaTicketRow | null;
    if (!row) return undefined;
    return {
      token: row.token,
      sign: row.sign,
      generationTime: row.generationTime,
      expirationTime: row.expirationTime,
    };
  }

  async set(key: WsaaTicketCacheKey, ticket: CachedWsaaTicket): Promise<void> {
    await callConvex(this.client, (client) =>
      client.mutation(api.tickets.saveTicket, {
        environment: key.environment,
        service: key.service,
        certificateFingerprint: key.certificateFingerprint,
        token: ticket.token,
        sign: ticket.sign,
        generationTime: ticket.generationTime,
        expirationTime: ticket.expirationTime,
      }),
    );
  }
}
