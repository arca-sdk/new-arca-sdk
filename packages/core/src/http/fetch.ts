import type { ClientRequest } from "node:http";
import { request, type RequestOptions } from "node:https";
import { addAbortSignal } from "node:stream";
import { TLSSocket } from "node:tls";

/**
 * ARCA/AFIP production servers still negotiate DHE key exchange with a
 * 1024-bit key, which OpenSSL 3 (Node >= 17) rejects with
 * ERR_SSL_DH_KEY_TOO_SMALL ("dh key too small"). Offering only ECDHE cipher
 * suites keeps the handshake away from the weak DH exchange without lowering
 * OpenSSL's security level.
 */
export const ARCA_COMPATIBLE_TLS_CIPHERS =
  "ECDHE-RSA-AES256-GCM-SHA384:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-SHA384:ECDHE-RSA-AES128-SHA256";

export interface CreateArcaFetchOptions {
  /** OpenSSL cipher list offered on TLS handshakes. Defaults to {@link ARCA_COMPATIBLE_TLS_CIPHERS}. */
  ciphers?: string;
  /** Additional trusted CA certificate(s) (tests, corporate proxies). */
  ca?: string | Buffer | Array<string | Buffer>;
  rejectUnauthorized?: boolean;
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/**
 * A fetch-compatible HTTPS client built on `node:https` so TLS options can be
 * customized — native fetch (undici) offers no per-call way to set the cipher
 * list. Supports what SOAP transports need (method, headers, string/binary
 * body); non-HTTPS URLs fall through to native fetch.
 */
export function createArcaFetch(options: CreateArcaFetchOptions = {}): typeof fetch {
  return createTransportFetch(options);
}

/** Optional, request-local hint for a known pair of consecutive SOAP POSTs. */
export function createTransportFetch(
  options: CreateArcaFetchOptions,
  pair?: { first: string; second: string },
): typeof fetch {
  let spare: ReturnType<typeof preparePost> | undefined;
  const tlsOptions: Pick<RequestOptions, "ciphers" | "ca" | "rejectUnauthorized"> = {
    ciphers: options.ciphers ?? ARCA_COMPATIBLE_TLS_CIPHERS,
  };

  if (options.ca !== undefined) {
    tlsOptions.ca = options.ca;
  }

  if (options.rejectUnauthorized !== undefined) {
    tlsOptions.rejectUnauthorized = options.rejectUnauthorized;
  }

  const arcaFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);

    if (url.protocol !== "https:") {
      return globalThis.fetch(input, init);
    }

    const requestHeaders = normalizeHeaders(init?.headers);
    const body = normalizeBody(init?.body);

    return new Promise<Response>((resolvePromise, rejectPromise) => {
      const action = pair && init?.method === "POST"
        ? requestHeaders.SOAPAction ?? requestHeaders.soapaction
        : undefined;
      const held = pair && action === pair.second ? spare?.take(url) : undefined;
      if (!held) spare?.discard();
      spare = undefined;
      const clientRequest =
        held ??
        request(url, {
          ...tlsOptions,
          method: init?.method ?? "GET",
          headers: requestHeaders,
          signal: init?.signal ?? undefined,
        });
      clientRequest.on("error", rejectPromise);
      if (held) {
        try {
          for (const [key, value] of Object.entries(requestHeaders)) held.setHeader(key, value);
          if (init?.signal) addAbortSignal(init.signal, held);
        } catch (error) {
          held.destroy();
          throw error;
        }
      }
      clientRequest.once("response", (incoming) => {
        const chunks: Buffer[] = [];

        incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
        incoming.on("error", rejectPromise);
        incoming.on("end", () => {
          const status = incoming.statusCode ?? 500;
          const responseBody = Buffer.concat(chunks);
          const responseHeaders = new Headers();

          for (const [name, value] of Object.entries(incoming.headers)) {
            if (value === undefined) {
              continue;
            }

            for (const item of Array.isArray(value) ? value : [value]) {
              responseHeaders.append(name, item);
            }
          }

          resolvePromise(
            new Response(
              NULL_BODY_STATUSES.has(status) || responseBody.length === 0 ? null : responseBody,
              { status, headers: responseHeaders },
            ),
          );
        });
      });

      if (body !== undefined) {
        clientRequest.write(body);
      }

      clientRequest.end();

      if (pair && action === pair.first) {
        spare = preparePost(url, tlsOptions);
        if (spare) clientRequest.once("error", spare.discard);
      }
    });
  };

  return arcaFetch as typeof fetch;
}

/**
 * Node connects on request() but sends no HTTP headers or body until the
 * first write/end. Never reuse a stale or failed reservation. After write,
 * failures belong to the normal SOAP reconciliation path, never a retry.
 */
function preparePost(url: URL, tlsOptions: RequestOptions) {
  let post: ClientRequest;
  try {
    post = request(url, { ...tlsOptions, method: "POST" });
  } catch {
    // Speculation must never fail the actual request.
    return undefined;
  }
  // A refused attempt or a WSFE business error may leave no second call.
  const lifetimeMs = 2_000;
  const expires = performance.now() + lifetimeMs;
  const timer = setTimeout(discard, lifetimeMs).unref();
  let waiting = true;
  function discard() {
    if (!waiting) return;
    waiting = false;
    clearTimeout(timer);
    post.destroy();
  }
  post.once("error", discard);
  post.once("response", discard);
  return {
    discard,
    take(target: URL) {
      const socket = post.socket;
      if (
        !waiting ||
        performance.now() >= expires ||
        target.href !== url.href ||
        post.destroyed ||
        post.headersSent ||
        !(socket instanceof TLSSocket) ||
        !socket.authorized ||
        !socket.readable ||
        !socket.writable
      ) return undefined;
      waiting = false;
      clearTimeout(timer);
      post.off("error", discard);
      post.off("response", discard);
      return post;
    },
  };
}

let defaultArcaFetch: typeof fetch | undefined;

/** Shared default instance used by SOAP transports when no fetch is injected. */
export function getDefaultArcaFetch(): typeof fetch {
  defaultArcaFetch ??= createArcaFetch();
  return defaultArcaFetch;
}

function normalizeHeaders(headers: RequestInit["headers"]): Record<string, string> {
  const result: Record<string, string> = {};

  if (headers === undefined || headers === null) {
    return result;
  }

  const entries: Iterable<readonly [string, string | undefined]> =
    headers instanceof Headers
      ? headers.entries()
      : Array.isArray(headers)
        ? headers.map((entry) => [entry[0] ?? "", entry[1]] as const)
        : Object.entries(headers);

  for (const [name, value] of entries) {
    if (name.length > 0 && value !== undefined) {
      result[name] = value;
    }
  }

  return result;
}

function normalizeBody(body: RequestInit["body"]): string | Uint8Array | undefined {
  if (body === undefined || body === null) {
    return undefined;
  }

  if (typeof body === "string" || body instanceof Uint8Array) {
    return body;
  }

  throw new TypeError("createArcaFetch only supports string or Uint8Array request bodies.");
}
