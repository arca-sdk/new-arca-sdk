import type {
  CachedWsaaTicket,
  WsaaTicketCache,
  WsaaTicketCacheKey,
} from "@arca-sdk/core";
import { api } from "../../convex/_generated/api";
import { callConvex, type WsaaTicketRow } from "./convex";

/**
 * WSAA ticket cache backed by the Convex `wsaaTickets` table, so login
 * tickets survive server restarts/redeploys. The SDK's auth provider layers
 * its own in-memory single-flight cache on top of this.
 */
export class ConvexWsaaTicketCache implements WsaaTicketCache {
  async get(key: WsaaTicketCacheKey): Promise<CachedWsaaTicket | undefined> {
    const row = (await callConvex((client) =>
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
    await callConvex((client) =>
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
