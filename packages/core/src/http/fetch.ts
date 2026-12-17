import { request, type RequestOptions } from "node:https";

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
      const clientRequest = request(
        url,
        {
          ...tlsOptions,
          method: init?.method ?? "GET",
          headers: requestHeaders,
          signal: init?.signal ?? undefined,
        },
        (incoming) => {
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
        },
      );

      clientRequest.on("error", rejectPromise);

      if (body !== undefined) {
        clientRequest.write(body);
      }

      clientRequest.end();
    });
  };

  return arcaFetch as typeof fetch;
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
