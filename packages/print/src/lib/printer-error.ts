import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { PrinterTransport } from "./printer-config";

export class PrinterError extends Data.TaggedError("PrinterError")<{
  transport: PrinterTransport;
  message: string;
  cause?: unknown;
}> {}

/** OS and browser rejections are recoverable device failures. */
export function deviceOperation<A>(
  transport: "usb" | "serial",
  message: string,
  run: () => Promise<A>,
) {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => new PrinterError({ transport, message, cause }),
  });
}

/** Device cleanup is best effort. A failed close must not hide a failed print. */
export function cleanup(release: () => Promise<void>) {
  return Effect.ignore(Effect.tryPromise(release));
}
