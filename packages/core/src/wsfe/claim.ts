import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { ArcaAmbiguousEmissionError, ArcaEmissionPendingError } from "../errors";
import type { WsfeClient } from "./client";
import { emitVoucher, type EmitVoucherRequest, type VoucherEmission, type VoucherIdentity } from "./emission";

/** What the store decided about an operation id when asked to claim it. */
export type EmissionClaim<Row> =
  /**
   * The caller may emit. `token` names this claim among the ones the
   * operation id has had: a claim abandoned by a stalled request is taken
   * over, and the token is what keeps that request, should it wake up, from
   * acting on its successor's claim. `priorAttempt` is the voucher an
   * earlier request left unresolved.
   */
  | { state: "claimed"; token: number; priorAttempt?: VoucherIdentity }
  /** Another request holds the claim and may still be in flight. */
  | { state: "pending" }
  /** A previous request already got the voucher authorized and recorded. */
  | { state: "recorded"; invoice: Row };

/**
 * Where the idempotency claim of one emission lives (a database row keyed by
 * the operation id). Every method must be atomic on its own, and the ones
 * taking a `token` must refuse (throw) or do nothing, as documented, once
 * the claim has been taken over and carries another.
 */
export interface EmissionClaimStore<Row> {
  claim(): Promise<EmissionClaim<Row>>;
  /**
   * Persists the voucher about to be requested; runs before FECAESolicitar
   * is sent. Must throw when `token` is no longer the claim's, so a request
   * that lost its claim sends nothing.
   */
  noteAttempt(attempt: VoucherIdentity, token: number): Promise<void>;
  /**
   * Lets go of a claim whose request failed before ARCA's answer was known:
   * frees it if no attempt was noted, otherwise keeps the attempt so the
   * next `claim()` hands it back as `priorAttempt`. Does nothing when
   * `token` is no longer the claim's.
   */
  release(token: number): Promise<void>;
  /**
   * Whether a voucher found at ARCA is already recorded as another
   * operation's (see EmitVoucherOptions.isRecordedElsewhere).
   */
  isRecordedElsewhere?(voucher: VoucherIdentity): Promise<boolean>;
}

/** Asks ARCA for one voucher on behalf of the claim `underEmissionClaim` holds. */
export type ClaimedEmit = (wsfe: WsfeClient, request: EmitVoucherRequest) => Promise<VoucherEmission>;

/**
 * The messages the two failures a user can do something about are reported
 * with, in the caller's language; each keeps the SDK error as its `cause`.
 */
export interface EmissionClaimMessages {
  /** For `ArcaEmissionPendingError`. */
  pending: string;
  /** For `ArcaAmbiguousEmissionError`. */
  ambiguous: string;
}

/**
 * Runs an emission under its idempotency claim, so one operation id never
 * gets two vouchers authorized:
 *
 * - a concurrent request is refused (`ArcaEmissionPendingError`);
 * - a retry after the voucher was recorded gets it back through `onRecorded`;
 * - a retry after a request that never learned ARCA's answer looks that
 *   voucher up before asking for another (see `emitVoucher`);
 * - a request whose claim was taken over while it stalled sends nothing.
 *
 * `run` must emit through the `emit` it receives and then record the
 * outcome, which is what resolves the claim. A failure before ARCA's answer
 * releases the claim; after it the claim is left for the record step (or a
 * later retry's reconciliation) to resolve.
 */
export function underEmissionClaim<Row, T>(
  store: EmissionClaimStore<Row>,
  onRecorded: (row: Row) => T,
  run: (emit: ClaimedEmit) => Promise<T>,
  messages?: EmissionClaimMessages,
): Promise<T> {
  let answered = false;
  const program = Effect.acquireUseRelease(
    Effect.tryPromise({ try: () => store.claim(), catch: (error) => error }),
    (claim) => {
      if (claim.state === "recorded") {
        return Effect.tryPromise({ try: async () => onRecorded(claim.invoice), catch: (error) => error });
      }
      if (claim.state === "pending") {
        return Effect.fail(
          new ArcaEmissionPendingError("An emission for this operation is already in progress."),
        );
      }

      const emit: ClaimedEmit = async (wsfe, request) => {
        const emission = await emitVoucher(wsfe, request, {
          ...(claim.priorAttempt ? { priorAttempt: claim.priorAttempt } : {}),
          ...(store.isRecordedElsewhere
            ? { isRecordedElsewhere: store.isRecordedElsewhere.bind(store) }
            : {}),
          onAttempt: (attempt) => store.noteAttempt(attempt, claim.token),
        });
        answered = true;
        return emission;
      };
      return Effect.tryPromise({ try: () => run(emit), catch: (error) => error });
    },
    (claim, exit) => {
      if (claim.state !== "claimed" || answered || Exit.isSuccess(exit)) return Effect.void;
      // Keep the original failure even if release fails. A later retry will
      // observe the stuck claim as pending.
      return Effect.ignore(Effect.tryPromise(() => store.release(claim.token)));
    },
  );
  return Effect.runPromise(
    program.pipe(
      Effect.mapError((error) => {
        if (messages && error instanceof ArcaEmissionPendingError) {
          return new Error(messages.pending, { cause: error });
        }
        if (messages && error instanceof ArcaAmbiguousEmissionError) {
          return new Error(messages.ambiguous, { cause: error });
        }
        return error;
      }),
    ),
  );
}
