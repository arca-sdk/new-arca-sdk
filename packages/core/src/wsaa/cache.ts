import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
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

export interface CachedWsaaTicket {
  token: string;
  sign: string;
  /** ISO 8601 */
  generationTime: string;
  /** ISO 8601 */
  expirationTime: string;
}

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
    async get(key) {
      const path = getCacheFilePath(resolvedDirectory, key);
      let content: string;

      try {
        content = await readFile(path, "utf8");
      } catch (cause) {
        if (isNodeError(cause) && cause.code === "ENOENT") {
          return undefined;
        }

        throw new ArcaAuthError("Unable to read WSAA ticket cache.", { cause });
      }

      return parseStoredTicket(content);
    },

    async set(key, ticket) {
      const path = getCacheFilePath(resolvedDirectory, key);
      const tempPath = `${path}.${process.pid}.${Date.now()}.tmp`;

      try {
        await mkdir(resolvedDirectory, { recursive: true, mode: 0o700 });
        await writeFile(tempPath, `${JSON.stringify(ticket, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
        await rename(tempPath, path);
      } catch (cause) {
        throw new ArcaAuthError("Unable to write WSAA ticket cache.", { cause });
      }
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

function parseStoredTicket(content: string): CachedWsaaTicket | undefined {
  let parsed: unknown;

  try {
    parsed = JSON.parse(content);
  } catch {
    return undefined;
  }

  if (!isCachedWsaaTicket(parsed)) {
    return undefined;
  }

  return {
    token: parsed.token,
    sign: parsed.sign,
    generationTime: parsed.generationTime,
    expirationTime: parsed.expirationTime,
  };
}

function isCachedWsaaTicket(value: unknown): value is CachedWsaaTicket {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Partial<CachedWsaaTicket>;

  return (
    typeof candidate.token === "string" &&
    candidate.token.length > 0 &&
    typeof candidate.sign === "string" &&
    candidate.sign.length > 0 &&
    typeof candidate.generationTime === "string" &&
    typeof candidate.expirationTime === "string" &&
    !Number.isNaN(new Date(candidate.expirationTime).getTime())
  );
}

function sanitizeForFilename(value: string): string {
  return value.replaceAll(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
