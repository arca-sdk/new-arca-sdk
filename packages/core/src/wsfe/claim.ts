import { ArcaSdkError } from "../errors";
import type { WsfeClient } from "./client";
import {
  emitVoucher,
  type EmitVoucherOptions,
  type EmitVoucherRequest,
  type VoucherEmission,
  type VoucherIdentity,
} from "./emission";

/** What the store decided about an operation id when asked to claim it. */
export type EmissionClaim<Row> =
  /** The caller may emit; `priorAttempt` is the voucher an earlier request left unresolved. */
  | { state: "claimed"; priorAttempt?: VoucherIdentity }
  /** Another request holds the claim and may still be in flight. */
  | { state: "pending" }
  /** A previous request already got the voucher authorized and recorded. */
  | { state: "recorded"; invoice: Row };

/**
 * Where the idempotency claim of one emission lives (a database row keyed by
 * the operation id). Every method must be atomic on its own.
 */
export interface EmissionClaimStore<Row> {
  claim(): Promise<EmissionClaim<Row>>;
  /** Persists the voucher about to be requested; runs before FECAESolicitar is sent. */
  noteAttempt(attempt: VoucherIdentity): Promise<void>;
  /**
   * Lets go of a claim whose request failed before ARCA's answer was known:
   * frees it if no attempt was noted, otherwise keeps the attempt so the
   * next `claim()` hands it back as `priorAttempt`.
   */
  release(): Promise<void>;
}

/** The operation id is claimed by a request that may still be in flight. */
export class ArcaEmissionPendingError extends ArcaSdkError {}

/** Asks ARCA for one voucher on behalf of the claim `underEmissionClaim` holds. */
export type ClaimedEmit = (
  wsfe: WsfeClient,
  request: EmitVoucherRequest,
  options?: Pick<EmitVoucherOptions, "isRecordedElsewhere">,
) => Promise<VoucherEmission>;

/**
 * Runs an emission under its idempotency claim, so one operation id never
 * gets two vouchers authorized:
 *
 * - a concurrent request is refused (`ArcaEmissionPendingError`);
 * - a retry after the voucher was recorded gets it back through `onRecorded`;
 * - a retry after a request that never learned ARCA's answer looks that
 *   voucher up before asking for another (see `emitVoucher`).
 *
 * `run` must emit through the `emit` it receives and then record the
 * outcome, which is what resolves the claim. A failure before ARCA's answer
 * releases the claim; after it the claim is left for the record step (or a
 * later retry's reconciliation) to resolve.
 */
export async function underEmissionClaim<Row, T>(
  store: EmissionClaimStore<Row>,
  onRecorded: (row: Row) => T,
  run: (emit: ClaimedEmit) => Promise<T>,
): Promise<T> {
  const claim = await store.claim();
  if (claim.state === "recorded") return onRecorded(claim.invoice);
  if (claim.state === "pending") {
    throw new ArcaEmissionPendingError("An emission for this operation is already in progress.");
  }

  let answered = false;
  const emit: ClaimedEmit = async (wsfe, request, options) => {
    const emission = await emitVoucher(wsfe, request, {
      ...options,
      ...(claim.priorAttempt ? { priorAttempt: claim.priorAttempt } : {}),
      onAttempt: (attempt) => store.noteAttempt(attempt),
    });
    answered = true;
    return emission;
  };

  try {
    return await run(emit);
  } catch (error) {
    if (!answered) {
      // The original error matters more than a claim that could not be let
      // go; a later retry surfaces the stuck claim as pending.
      await store.release().catch(() => undefined);
    }
    throw error;
  }
}
