import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ConvexError } from "convex/values";
import { PosError } from "../src/lib/errors";

const encodePosError = Schema.encodeSync(PosError);

/**
 * Runs a function's Effect where Convex expects a promise: the handler of a
 * query or mutation. A {@link PosError} reaches the page as a ConvexError
 * carrying the encoded error, which #/lib/errors decodes and words; anything
 * else is a bug and is thrown as is, so Convex logs it and (in production)
 * shows the page only "Server Error". Either way a mutation's writes are
 * rolled back.
 *
 * Functions move to Effect one at a time: a handler that still throws plain
 * errors keeps calling the helpers that are already Effects through
 * `Effect.runPromise`/`Effect.runSync`, which throw the error itself.
 */
export async function runEffect<A>(
  effect: Effect.Effect<A, PosError>,
): Promise<A> {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) return exit.value;
  const error = Cause.findErrorOption(exit.cause);
  if (Option.isSome(error)) {
    throw new ConvexError(encodePosError(error.value));
  }
  throw Cause.squash(exit.cause);
}
