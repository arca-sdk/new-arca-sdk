import * as Effect from "effect/Effect";
import * as Scheduler from "effect/Scheduler";
import * as Schema from "effect/Schema";
import { ConvexError } from "convex/values";
import { PosError } from "../src/lib/errors";
import { requireOrgId } from "./auth";
import type { QueryCtx } from "./_generated/server";

// Convex queries and mutations can yield to microtasks but cannot use
// timers. This also covers large batches that yield between CPU-bound checks.
const scheduler = new Scheduler.MixedScheduler("sync");
const encodePosError = Schema.encodeSync(PosError);

/**
 * Runs a function's Effect where Convex expects a promise: the handler of a
 * query or mutation. A {@link PosError} reaches the page as a ConvexError
 * carrying the encoded error, which #/lib/errors decodes and words; anything
 * else is a bug and is thrown as is, so Convex logs it and (in production)
 * shows the page only "Server Error". Either way a mutation's writes are
 * rolled back.
 */
export function runEffect<A>(
  effect: Effect.Effect<A, PosError>,
): Promise<A> {
  return Effect.runPromise(
    effect.pipe(Effect.mapError((error) => new ConvexError(encodePosError(error)))),
    { scheduler },
  );
}

/** Keep independent database operations in flight without queuing a whole large cart. */
export function mapConcurrent<A, B>(
  entries: Iterable<A>,
  run: (entry: A) => Promise<B>,
): Promise<B[]> {
  return runEffect(
    Effect.forEach(entries, (entry) => Effect.promise(() => run(entry)), {
      concurrency: 16,
    }),
  );
}

/** Authenticate once and run the whole handler in the same fiber and transaction. */
export function runOrgEffect<A>(
  ctx: QueryCtx,
  run: (orgId: string) => Generator<Effect.Effect<unknown, PosError>, A, unknown>,
): Promise<A> {
  return runEffect(
    Effect.gen(function* () {
      const orgId = yield* Effect.promise(() => requireOrgId(ctx));
      return yield* run(orgId);
    }),
  );
}
