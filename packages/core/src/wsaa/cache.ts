import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ArcaAuthError } from "../errors";
import type { ArcaEnvironment } from "../environments";
import type { PemInput } from "./cms";

export interface WsaaTicketCacheKey {
  environment: ArcaEnvironment;
  service: string;
  /** sha256 hex of the certificate PEM, computed by the SDK. */
  certificateFingerprint: string;
}

const CachedWsaaTicket = Schema.Struct({
  token: Schema.NonEmptyString,
  sign: Schema.NonEmptyString,
  generationTime: Schema.String,
  expirationTime: Schema.String.check(Schema.makeFilter((value) => Number.isFinite(Date.parse(value)))),
});
export type CachedWsaaTicket = typeof CachedWsaaTicket.Type;
const decodeTicket = Schema.decodeUnknownOption(Schema.fromJsonString(CachedWsaaTicket));

export interface WsaaTicketCache {
  get(key: WsaaTicketCacheKey): Promise<CachedWsaaTicket | undefined>;
  set(key: WsaaTicketCacheKey, ticket: CachedWsaaTicket): Promise<void>;
}

/** sha256 hex fingerprint of a certificate PEM (string or Buffer). */
export function computeCertificateFingerprint(certificate: PemInput): string {
  const content = Buffer.isBuffer(certificate) ? certificate : Buffer.from(certificate, "utf8");
  return createHash("sha256").update(content).digest("hex");
}

export function createInMemoryWsaaTicketCache(): WsaaTicketCache {
  const tickets = new Map<string, CachedWsaaTicket>();

  return {
    async get(key) {
      return tickets.get(serializeCacheKey(key));
    },

    async set(key, ticket) {
      tickets.set(serializeCacheKey(key), ticket);
    },
  };
}

/**
 * A file-backed ticket cache: one JSON file per cache key inside `directory`.
 * Writes are atomic (temp file + rename) with restrictive modes (0700 directory,
 * 0600 files). Corrupt or missing files read as `undefined`.
 */
export function createFileWsaaTicketCache(directory: string): WsaaTicketCache {
  const resolvedDirectory = resolve(directory);

  return {
    get(key) {
      const path = getCacheFilePath(resolvedDirectory, key);
      return Effect.runPromise(
        Effect.tryPromise({
          try: () => readFile(path, "utf8"),
          catch: (cause) => new ArcaAuthError("Unable to read WSAA ticket cache.", { cause }),
        }).pipe(
          Effect.map((content) => Option.getOrUndefined(decodeTicket(content))),
          Effect.catchIf(
            ({ cause }) => isNodeError(cause) && cause.code === "ENOENT",
            () => Effect.succeed(undefined),
          ),
        ),
      );
    },

    set(key, ticket) {
      const path = getCacheFilePath(resolvedDirectory, key);
      const tempPath = `${path}.${randomUUID()}.tmp`;
      return Effect.runPromise(
        Effect.tryPromise({
          try: async () => {
            await mkdir(resolvedDirectory, { recursive: true, mode: 0o700 });
            await writeFile(tempPath, `${JSON.stringify(ticket, null, 2)}\n`, {
              encoding: "utf8",
              mode: 0o600,
            });
            await rename(tempPath, path);
          },
          catch: (cause) => new ArcaAuthError("Unable to write WSAA ticket cache.", { cause }),
        }).pipe(Effect.onError(() => Effect.ignore(Effect.tryPromise(() => rm(tempPath, { force: true }))))),
      );
    },
  };
}

function serializeCacheKey(key: WsaaTicketCacheKey): string {
  return `${key.environment}|${key.service}|${key.certificateFingerprint}`;
}

function getCacheFilePath(directory: string, key: WsaaTicketCacheKey): string {
  const filename = [
    sanitizeForFilename(key.environment),
    sanitizeForFilename(key.service),
    key.certificateFingerprint.slice(0, 16),
  ].join("-");

  return join(directory, `${filename}.json`);
}

function sanitizeForFilename(value: string): string {
  return value.replaceAll(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
