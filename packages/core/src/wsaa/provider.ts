import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { ArcaConfigurationError } from "../errors";
import { resolveArcaEndpoints, type ArcaEnvironment } from "../environments";
import { authFailure, type ArcaAuthProvider } from "../auth";
import { normalizePemInput, type PemInput } from "./cms";
import { computeCertificateFingerprint, type WsaaTicketCache, type WsaaTicketCacheKey } from "./cache";
import { performWsaaLogin, type WsaaLoginOptions } from "./login";

export interface CreateWsaaAuthProviderOptions {
  environment: ArcaEnvironment;
  /** e.g. "wsfe" */
  service: string;
  /** PEM */
  certificate: PemInput;
  /** PEM */
  privateKey: PemInput;
  privateKeyPassphrase?: string;
  /** External ticket cache; an in-memory single-flight cache always applies on top. */
  cache?: WsaaTicketCache;
  /** Refresh this long before expiry. Default: 5 minutes. */
  refreshMarginMs?: number;
  /** Override the WSAA endpoint. */
  endpoint?: string;
  fetch?: typeof globalThis.fetch;
}

const DEFAULT_REFRESH_MARGIN_MS = 5 * 60_000;

interface ResolvedTicket {
  token: string;
  sign: string;
  expirationTime: Date;
}

/**
 * Creates an auth provider backed by WSAA certificate authentication.
 *
 * - Single-flight: concurrent callers share one in-flight loginCms request.
 * - Check order: in-memory ticket, then the external cache, then loginCms.
 * - Writes fresh tickets through to the external cache.
 * - WSAA rejects a second login while a TA is still valid, so on login failure
 *   the external cache is re-checked before the error is thrown.
 */
export function createWsaaAuthProvider(options: CreateWsaaAuthProviderOptions): ArcaAuthProvider {
  const source = Effect.runSync(makeTicketSource(options));
  return source(options.cache);
}

// Request-scoped even when a server reuses the same ticket across sessions.
class TicketStore extends Context.Service<TicketStore, { readonly cache: WsaaTicketCache | undefined }>()(
  "@arca-sdk/core/TicketStore",
) {}

export const makeTicketSource = Effect.fnUntraced(function* (
  options: Omit<CreateWsaaAuthProviderOptions, "cache">,
) {
  if (typeof options.service !== "string" || options.service.trim().length === 0) {
    throw new ArcaConfigurationError('WSAA service must be a non-empty string (e.g. "wsfe").');
  }

  const endpoint = options.endpoint ?? resolveArcaEndpoints(options.environment).wsaa;
  const refreshMarginMs = options.refreshMarginMs ?? DEFAULT_REFRESH_MARGIN_MS;
  const certificatePem = normalizePemInput(options.certificate, "certificate");
  const cacheKey: WsaaTicketCacheKey = {
    environment: options.environment,
    service: options.service,
    certificateFingerprint: computeCertificateFingerprint(certificatePem),
  };
  const loginOptions: WsaaLoginOptions = {
    endpoint,
    certificate: options.certificate,
    privateKey: options.privateKey,
    ...(options.privateKeyPassphrase === undefined
      ? {}
      : { privateKeyPassphrase: options.privateKeyPassphrase }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  };

  let memoryTicket: ResolvedTicket | undefined;
  const isUsable = (expirationTime: Date, now: number) => expirationTime.getTime() - refreshMarginMs > now;
  const readExternalCache = Effect.gen(function* () {
    const { cache } = yield* TicketStore;
    if (!cache) return;
    const cached = yield* Effect.tryPromise({
      try: () => cache.get(cacheKey),
      catch: (cause) => cause,
    });
    if (!cached) return;
    const expirationTime = new Date(cached.expirationTime);
    if (!isUsable(expirationTime, yield* Clock.currentTimeMillis)) return;
    return { token: cached.token, sign: cached.sign, expirationTime };
  });

  const refresh = Effect.gen(function* () {
    const cached = yield* readExternalCache;
    if (cached) return cached;

    const login = yield* Effect.result(performWsaaLogin(options.service, loginOptions));
    if (Result.isFailure(login)) {
      // A different process may have acquired the only valid ticket. A
      // failed second read must never hide the reason loginCms failed.
      const fallback = yield* readExternalCache.pipe(Effect.orElseSucceed(() => undefined));
      if (fallback) return fallback;
      return yield* Effect.fail(login.failure);
    }

    const { token, sign, expirationTime, generationTime } = login.success;
    const ticket = { token, sign, expirationTime };
    const { cache } = yield* TicketStore;
    if (cache) {
      // WSAA won't issue a replacement if the external write fails.
      memoryTicket = ticket;
      yield* Effect.tryPromise({
        try: () =>
          cache.set(cacheKey, {
            token,
            sign,
            generationTime: generationTime.toISOString(),
            expirationTime: expirationTime.toISOString(),
          }),
        catch: (cause) => cause,
      });
    }
    return ticket;
  });

  // Coalesce only overlapping refreshes. The ticket's absolute expiration,
  // including the refresh margin, determines reuse after the lookup ends.
  const inFlight = yield* Cache.make({
    requireServicesAt: "lookup",
    capacity: 1,
    timeToLive: 0,
    lookup: (_service: string) => refresh.pipe(Effect.catch(authFailure)),
  });
  const ticket = Effect.gen(function* () {
    if (memoryTicket && isUsable(memoryTicket.expirationTime, yield* Clock.currentTimeMillis)) {
      return memoryTicket;
    }
    memoryTicket = yield* Cache.get(inFlight, options.service);
    return memoryTicket;
  });
  return (cache: WsaaTicketCache | undefined): ArcaAuthProvider => {
    const ticketEffect = Effect.provideService(ticket, TicketStore, { cache });
    return Object.assign(() => Effect.runPromise(ticketEffect), { ticketEffect });
  };
});
