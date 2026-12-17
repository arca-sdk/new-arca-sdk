import type { VoucherIdentity } from "./wsfe/emission";

export interface ArcaErrorOptions {
  cause?: unknown;
  endpoint?: string;
  operation?: string;
}

export class ArcaSdkError extends Error {
  readonly endpoint?: string;
  readonly operation?: string;

  constructor(message: string, options: ArcaErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;

    if (options.endpoint !== undefined) {
      this.endpoint = options.endpoint;
    }

    if (options.operation !== undefined) {
      this.operation = options.operation;
    }
  }
}

export class ArcaConfigurationError extends ArcaSdkError {
  readonly _tag = "ArcaConfigurationError";
}

export class ArcaAuthError extends ArcaSdkError {
  readonly _tag = "ArcaAuthError";
}

/**
 * Network-level failure reaching the ARCA endpoint (DNS, TLS, refused or
 * dropped connection). The message includes the root cause that native fetch
 * hides behind a generic "fetch failed"; the original error is in `cause`.
 */
export class ArcaNetworkError extends ArcaSdkError {
  readonly _tag = "ArcaNetworkError";
}

/**
 * The network failure behind an error that means ARCA could not be reached
 * at all: an `ArcaNetworkError` thrown by a web service call, or the WSAA
 * login in front of it failing on one (an `ArcaAuthError` whose cause is
 * the `ArcaNetworkError`). `undefined` for anything else, including an
 * `ArcaAuthError` that ARCA did answer (a rejected certificate).
 */
export function unreachableArcaError(error: unknown): ArcaNetworkError | undefined {
  if (error instanceof ArcaNetworkError) return error;
  if (error instanceof ArcaAuthError && error.cause instanceof ArcaNetworkError) return error.cause;
  return undefined;
}

export interface DescribeErrorChainOptions {
  /**
   * Ends the summary before the first error of the chain that matches, as
   * when that error and its causes are already explained by the messages
   * above it. Never applied to `error` itself.
   */
  stopAt?: (error: unknown) => boolean;
}

/**
 * Flattens an error's `cause` chain into a readable one-line summary,
 * e.g. "fetch failed: getaddrinfo ENOTFOUND wswhomo.afip.gov.ar".
 */
export function describeErrorChain(error: unknown, options: DescribeErrorChainOptions = {}): string {
  const parts: string[] = [];
  let current: unknown = error;

  for (let depth = 0; depth < 8 && current !== undefined && current !== null; depth += 1) {
    if (depth > 0 && options.stopAt?.(current)) break;
    if (current instanceof Error) {
      const code = (current as NodeJS.ErrnoException).code;
      const message = current.message || current.name;
      parts.push(code !== undefined && !message.includes(code) ? `${message} (${code})` : message);
      current = current.cause;
    } else {
      parts.push(String(current));
      break;
    }
  }

  // AggregateError (e.g. Happy Eyeballs connect failures) hides details in `errors`.
  if (error instanceof AggregateError && error.errors.length > 0) {
    const nested = error.errors.slice(0, 3).map((inner) => describeErrorChain(inner));
    parts.push(...nested);
  }

  const unique = [...new Set(parts.filter((part) => part.length > 0))];
  return unique.join(": ") || "unknown error";
}

export interface ArcaSoapFaultErrorOptions extends ArcaErrorOptions {
  faultCode?: string;
  faultString?: string;
}

export class ArcaSoapFaultError extends ArcaSdkError {
  readonly _tag = "ArcaSoapFaultError";

  readonly faultCode?: string;
  readonly faultString?: string;

  constructor(message: string, options: ArcaSoapFaultErrorOptions = {}) {
    super(message, options);

    if (options.faultCode !== undefined) {
      this.faultCode = options.faultCode;
    }

    if (options.faultString !== undefined) {
      this.faultString = options.faultString;
    }
  }
}

export interface ArcaUnexpectedResponseErrorOptions extends ArcaErrorOptions {
  responseSnippet?: string;
  status?: number;
}

export class ArcaUnexpectedResponseError extends ArcaSdkError {
  readonly _tag = "ArcaUnexpectedResponseError";

  readonly responseSnippet?: string;
  readonly status?: number;

  constructor(message: string, options: ArcaUnexpectedResponseErrorOptions = {}) {
    super(message, options);

    if (options.responseSnippet !== undefined) {
      this.responseSnippet = options.responseSnippet;
    }

    if (options.status !== undefined) {
      this.status = options.status;
    }
  }
}

/**
 * FECAESolicitar was sent and whether ARCA authorized the voucher could not
 * be established: the answer never arrived (or was unreadable) and
 * FECompConsultar could not settle it. Asking for a new voucher now could
 * authorize the same sale twice; call `emitVoucher` again with `voucher` as
 * the `priorAttempt` instead.
 */
export class ArcaAmbiguousEmissionError extends ArcaSdkError {
  readonly _tag = "ArcaAmbiguousEmissionError";
  readonly voucher: VoucherIdentity;

  constructor(voucher: VoucherIdentity, cause: unknown) {
    super(
      `FECAESolicitar for voucher ${voucher.voucherType}-${voucher.pointOfSale}-${voucher.voucherNumber} ` +
        "ended without a known outcome.",
      { cause, operation: "FECAESolicitar" },
    );
    this.voucher = voucher;
  }
}

/** The operation id is claimed by a request that may still be in flight. */
export class ArcaEmissionPendingError extends ArcaSdkError {
  readonly _tag = "ArcaEmissionPendingError";
}
