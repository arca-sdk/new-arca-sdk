/**
 * Idempotent server operations — a factura, a sale, anything that must not
 * run twice for one request. The caller's store claims the operation id
 * atomically before any work starts, so a concurrent request (or a retry
 * while the outcome is unknown) is refused instead of doing the work again,
 * and a retry after a lost response gets the recorded result back.
 */

/** What the store decided for an operation id. */
export type OperationClaim<TRecorded> =
  | { state: "claimed" }
  | { state: "pending" }
  | { state: "recorded"; recorded: TRecorded };

export interface OperationStore<TRecorded, TResult> {
  /** Claims the id, or reports that it is taken or already has a result. */
  claim(): Promise<OperationClaim<TRecorded>>;
  /** Frees a claim whose work failed before it produced anything. */
  release(): Promise<void>;
  /** Rebuilds the result from what a previous attempt recorded. */
  replay(recorded: TRecorded): TResult;
  /** Shown when the id is already being worked on or ended without a record. */
  pendingMessage: string;
}

/**
 * Runs `run` under the claim of one operation id. Rejected or failed attempts
 * are not replayed — a retry gets a fresh claim.
 *
 * `run` must call `markAuthorized` the moment the irreversible step happened
 * (WSFE answered, the printer fired): before that, a failure releases the
 * claim so a retry runs free; after it, only the caller's own recording may
 * resolve the claim — if persisting fails, the pending claim keeps blocking
 * retries instead of repeating the step.
 */
export async function withOperationClaim<TRecorded, TResult>(
  store: OperationStore<TRecorded, TResult>,
  run: (markAuthorized: () => void) => Promise<TResult>,
): Promise<TResult> {
  const claim = await store.claim();
  if (claim.state === "recorded") return store.replay(claim.recorded);
  if (claim.state === "pending") throw new Error(store.pendingMessage);

  let authorized = false;
  try {
    return await run(() => {
      authorized = true;
    });
  } catch (error) {
    if (!authorized) {
      await store.release().catch((releaseError: unknown) => {
        // The claim could not be freed; the original error still matters
        // more, and a later retry will surface the stuck claim clearly.
        console.error("[Liberación de operación]", releaseError);
      });
    }
    throw error;
  }
}
