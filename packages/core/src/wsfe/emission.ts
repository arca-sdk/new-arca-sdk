import {
  ArcaAuthError,
  ArcaConfigurationError,
  ArcaSdkError,
  ArcaSoapFaultError,
  unreachableArcaError,
} from "../errors";
import type { WsfeClient } from "./client";
import type * as WsfeTypes from "./types.generated";

/** One `Errors.Err` / `Observaciones.Obs` entry of a WSFE response. */
export interface WsfeMessage {
  code: number;
  msg: string;
}

export function toWsfeMessages(entries: { Code: number; Msg?: string }[] | undefined): WsfeMessage[] {
  if (!entries) return [];
  return entries.map((entry) => ({ code: entry.Code, msg: entry.Msg ?? "" }));
}

/** What identifies one voucher at ARCA, besides the issuer's CUIT. */
export interface VoucherIdentity {
  pointOfSale: number;
  voucherType: number;
  voucherNumber: number;
}

/** A voucher as FECAESolicitar is asked for it; `emitVoucher` numbers it. */
export type VoucherDetail = Omit<WsfeTypes.FECAEDetRequest, "CbteDesde" | "CbteHasta">;

export interface EmitVoucherRequest {
  pointOfSale: number;
  voucherType: number;
  detail: VoucherDetail;
}

export interface EmitVoucherOptions {
  /**
   * The voucher a previous attempt at this same request asked ARCA for,
   * when that attempt never learned the answer. It is looked up first, and
   * returned instead of a second voucher if ARCA did authorize it.
   */
  priorAttempt?: VoucherIdentity;
  /**
   * Called with the voucher about to be requested, before FECAESolicitar is
   * sent: the place to persist it so a later call can pass it back as
   * `priorAttempt`. If it throws, nothing is sent.
   */
  onAttempt?: (voucher: VoucherIdentity) => Promise<void> | void;
  /**
   * Asked before a voucher found at ARCA is taken for this request's: whether
   * the caller already holds it as another operation's. ARCA only tells the
   * receiver and the total, and two sales of the same amount to a consumidor
   * final look alike — the second one, emitted while the first was still
   * unresolved, takes the number the first one asked for.
   */
  isRecordedElsewhere?: (voucher: VoucherIdentity) => Promise<boolean>;
}

export interface VoucherEmission {
  /** The voucher the outcome is about (the prior attempt's, when that one was found). */
  voucher: VoucherIdentity;
  status: "approved" | "rejected";
  cae?: string;
  /** yyyymmdd */
  caeExpiration?: string;
  errors: WsfeMessage[];
  observations: WsfeMessage[];
  /** True when the CAE was read back with FECompConsultar instead of from FECAESolicitar's answer. */
  reconciled: boolean;
}

/**
 * FECAESolicitar was sent and whether ARCA authorized the voucher could not
 * be established: the answer never arrived (or was unreadable) and
 * FECompConsultar could not settle it. Asking for a new voucher now could
 * authorize the same sale twice; call `emitVoucher` again with `voucher` as
 * the `priorAttempt` instead.
 */
export class ArcaAmbiguousEmissionError extends ArcaSdkError {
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

/**
 * Whether an emission failed for want of ARCA's answer, as opposed to ARCA
 * (or a validation) saying no: the request went out and its outcome stayed
 * unknown (`ArcaAmbiguousEmissionError`), or ARCA could not be reached at
 * all — WSFE, or the WSAA login in front of it (see `unreachableArcaError`).
 * Either way the sale happened and its voucher is still owed: the apps keep
 * it waiting on that voucher, to be asked again once ARCA answers.
 */
export function isUnansweredEmission(error: unknown): boolean {
  return error instanceof ArcaAmbiguousEmissionError || unreachableArcaError(error) !== undefined;
}

/** The number of the last voucher ARCA authorized in a series. */
export async function lastAuthorizedVoucherNumber(
  wsfe: WsfeClient,
  pointOfSale: number,
  voucherType: number,
): Promise<number> {
  const last = await wsfe.FECompUltimoAutorizado({ PtoVta: pointOfSale, CbteTipo: voucherType });
  const errors = toWsfeMessages(last.Errors?.Err);
  if (errors.length > 0) {
    throw new ArcaSdkError(`FECompUltimoAutorizado: ${describeMessages(errors)}`, {
      operation: "FECompUltimoAutorizado",
    });
  }
  return last.CbteNro ?? 0;
}

/**
 * Looks a voucher up with FECompConsultar and returns its authorization when
 * ARCA holds it approved *and* it is the one `detail` describes (same
 * receiver, total and credited voucher) — the number alone does not prove
 * that, since another terminal of the same point of sale may have taken it.
 * `undefined` means ARCA did not authorize that request under that number.
 * Throws when the lookup itself fails, i.e. when the question stays open.
 */
export async function findAuthorizedVoucher(
  wsfe: WsfeClient,
  voucher: VoucherIdentity,
  detail: VoucherDetail,
): Promise<VoucherEmission | undefined> {
  const response = await wsfe.FECompConsultar({
    FeCompConsReq: {
      CbteTipo: voucher.voucherType,
      CbteNro: voucher.voucherNumber,
      PtoVta: voucher.pointOfSale,
    },
  });
  const found = response.ResultGet;
  if (!found) {
    const errors = toWsfeMessages(response.Errors?.Err);
    // 602: "no existen datos en nuestros registros" for that voucher.
    if (errors.length === 0 || errors.every((error) => error.code === 602)) return undefined;
    throw new ArcaSdkError(`FECompConsultar: ${describeMessages(errors)}`, { operation: "FECompConsultar" });
  }
  if (found.Resultado !== "A" || !found.CodAutorizacion || !describesSameVoucher(found, detail)) {
    return undefined;
  }
  return {
    voucher,
    status: "approved",
    cae: found.CodAutorizacion,
    ...(found.FchVto ? { caeExpiration: found.FchVto } : {}),
    errors: [],
    observations: toWsfeMessages(found.Observaciones?.Obs),
    reconciled: true,
  };
}

/**
 * Authorizes one voucher: takes the next number of its series, asks
 * FECAESolicitar for the CAE and reads the answer — without ever reporting
 * as "rejected" a voucher ARCA may have authorized.
 *
 * When the answer is missing (transport failure after the request left,
 * unreadable response, a response with neither a result nor errors) the
 * voucher is looked up with FECompConsultar. Found: it is returned as
 * approved. Still unknown: `ArcaAmbiguousEmissionError`, and the caller must
 * come back with `priorAttempt` rather than emit afresh. Any other error
 * means ARCA authorized nothing.
 */
export async function emitVoucher(
  wsfe: WsfeClient,
  request: EmitVoucherRequest,
  options: EmitVoucherOptions = {},
): Promise<VoucherEmission> {
  const { pointOfSale, voucherType, detail } = request;
  const prior = options.priorAttempt;
  const last = await lastAuthorizedVoucherNumber(wsfe, pointOfSale, voucherType);

  if (prior) {
    // Within the same series the prior number can only be authorized if the
    // series already reached it; otherwise there is nothing to look up.
    const sameSeries = prior.pointOfSale === pointOfSale && prior.voucherType === voucherType;
    if (!sameSeries || last >= prior.voucherNumber) {
      const found = await lookUp(wsfe, prior, detail, undefined, options);
      if (found) return found;
    }
  }

  const voucher: VoucherIdentity = { pointOfSale, voucherType, voucherNumber: last + 1 };
  await options.onAttempt?.(voucher);

  let response: WsfeTypes.FECAESolicitarResponse;
  try {
    response = await wsfe.FECAESolicitar({
      FeCAEReq: {
        FeCabReq: { CantReg: 1, PtoVta: pointOfSale, CbteTipo: voucherType },
        FeDetReq: {
          FECAEDetRequest: [{ ...detail, CbteDesde: voucher.voucherNumber, CbteHasta: voucher.voucherNumber }],
        },
      },
    });
  } catch (error) {
    // Failed before anything was sent (WSAA login, configuration).
    if (error instanceof ArcaAuthError || error instanceof ArcaConfigurationError) throw error;
    const found = await lookUp(wsfe, voucher, detail, error, options);
    if (found) return found;
    // ARCA answered with a fault and holds no such voucher: nothing was
    // authorized. Without an answer the request may still be in process.
    if (error instanceof ArcaSoapFaultError) throw error;
    throw new ArcaAmbiguousEmissionError(voucher, error);
  }

  const result = response.FeDetResp?.FECAEDetResponse?.[0];
  const errors = toWsfeMessages(response.Errors?.Err);
  const observations = toWsfeMessages(result?.Observaciones?.Obs);

  if (result?.Resultado === "A" && result.CAE) {
    return {
      voucher,
      status: "approved",
      cae: result.CAE,
      ...(result.CAEFchVto ? { caeExpiration: result.CAEFchVto } : {}),
      errors,
      observations,
      reconciled: false,
    };
  }

  // A rejection is final, except that of a repeated attempt at the same
  // number: the first one may have been authorized while this one was on its
  // way, which ARCA reports as a rejection (10016, not the next number).
  const rejected = result?.Resultado === "R" || errors.length > 0;
  if (!rejected || prior?.voucherNumber === voucher.voucherNumber) {
    const found = await lookUp(wsfe, voucher, detail, undefined, options);
    if (found) return found;
  }
  return { voucher, status: "rejected", errors, observations, reconciled: false };
}

/**
 * `findAuthorizedVoucher`, minus a voucher the caller holds as another
 * operation's, and with a failed lookup reported as the ambiguity it leaves.
 */
async function lookUp(
  wsfe: WsfeClient,
  voucher: VoucherIdentity,
  detail: VoucherDetail,
  cause: unknown,
  options: EmitVoucherOptions,
): Promise<VoucherEmission | undefined> {
  try {
    const found = await findAuthorizedVoucher(wsfe, voucher, detail);
    if (found && (await options.isRecordedElsewhere?.(voucher))) return undefined;
    return found;
  } catch (lookupError) {
    throw new ArcaAmbiguousEmissionError(voucher, cause ?? lookupError);
  }
}

function describesSameVoucher(found: WsfeTypes.FECompConsResponse, detail: VoucherDetail): boolean {
  const asoc = detail.CbtesAsoc?.CbteAsoc?.[0];
  const foundAsoc = found.CbtesAsoc?.CbteAsoc?.[0];
  return (
    Number(found.DocTipo) === Number(detail.DocTipo) &&
    Number(found.DocNro) === Number(detail.DocNro) &&
    toCents(found.ImpTotal) === toCents(detail.ImpTotal) &&
    (asoc === undefined ||
      (foundAsoc !== undefined &&
        Number(foundAsoc.Tipo) === Number(asoc.Tipo) &&
        Number(foundAsoc.PtoVta) === Number(asoc.PtoVta) &&
        Number(foundAsoc.Nro) === Number(asoc.Nro)))
  );
}

function toCents(amount: WsfeTypes.ArcaDouble): number {
  return Math.round(Number(amount) * 100);
}

function describeMessages(messages: WsfeMessage[]): string {
  return messages.map((message) => `[${message.code}] ${message.msg}`).join("; ");
}
