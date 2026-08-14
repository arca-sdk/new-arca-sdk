import { ArcaConfigurationError } from "../errors";
import { resolveArcaEndpoints, type ArcaEnvironment } from "../environments";
import type { ArcaAuthProvider, ArcaAuthTicket } from "../auth";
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
  if (typeof options.service !== "string" || options.service.trim().length === 0) {
    throw new ArcaConfigurationError("WSAA service must be a non-empty string (e.g. \"wsfe\").");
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
    ...(options.privateKeyPassphrase === undefined ? {} : { privateKeyPassphrase: options.privateKeyPassphrase }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  };

  let memoryTicket: ResolvedTicket | undefined;
  let inFlight: Promise<ArcaAuthTicket> | undefined;

  const isUsable = (expirationTime: Date): boolean => expirationTime.getTime() - refreshMarginMs > Date.now();

  const readExternalCache = async (): Promise<ResolvedTicket | undefined> => {
    if (!options.cache) {
      return undefined;
    }

    const cached = await options.cache.get(cacheKey);

    if (!cached) {
      return undefined;
    }

    const expirationTime = new Date(cached.expirationTime);

    if (Number.isNaN(expirationTime.getTime()) || !isUsable(expirationTime)) {
      return undefined;
    }

    return {
      token: cached.token,
      sign: cached.sign,
      expirationTime,
    };
  };

  const refresh = async (): Promise<ArcaAuthTicket> => {
    const cachedTicket = await readExternalCache();

    if (cachedTicket) {
      memoryTicket = cachedTicket;
      return cachedTicket;
    }

    let loginTicket;

    try {
      loginTicket = await performWsaaLogin(options.service, loginOptions);
    } catch (error) {
      // WSAA refuses a second login while a TA is valid ("El CEE ya posee un
      // TA valido"): another process may have logged in first, so re-check the
      // external cache before surfacing the failure.
      let fallbackTicket: ResolvedTicket | undefined;

      try {
        fallbackTicket = await readExternalCache();
      } catch {
        fallbackTicket = undefined;
      }

      if (fallbackTicket) {
        memoryTicket = fallbackTicket;
        return fallbackTicket;
      }

      throw error;
    }

    const ticket: ResolvedTicket = {
      token: loginTicket.token,
      sign: loginTicket.sign,
      expirationTime: loginTicket.expirationTime,
    };

    memoryTicket = ticket;

    if (options.cache) {
      await options.cache.set(cacheKey, {
        token: loginTicket.token,
        sign: loginTicket.sign,
        generationTime: loginTicket.generationTime.toISOString(),
        expirationTime: loginTicket.expirationTime.toISOString(),
      });
    }

    return ticket;
  };

  return async () => {
    if (memoryTicket && isUsable(memoryTicket.expirationTime)) {
      return memoryTicket;
    }

    if (!inFlight) {
      inFlight = refresh().finally(() => {
        inFlight = undefined;
      });
    }

    return inFlight;
  };
}
