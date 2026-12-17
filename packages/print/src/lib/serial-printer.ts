/// <reference path="./webserial.d.ts" />
/**
 * Web Serial transport for ESC/POS printers on an RS-232 port or a USB-serial
 * adapter. Works in Chrome and Edge over HTTPS/localhost and in the desktop
 * app; the first print opens the port chooser and later prints reuse the
 * already-authorized port.
 */
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { cleanup, deviceOperation, PrinterError } from "./printer-error";
import type { PrinterConfig } from "./printer-config";

export function isWebSerialSupported(): boolean {
  return typeof navigator !== "undefined" && navigator.serial !== undefined;
}

/** Gives back every authorized port, so the next print asks again. */
export async function forgetSerialPrinters(): Promise<void> {
  const serial = typeof navigator === "undefined" ? undefined : navigator.serial;
  for (const port of (await serial?.getPorts()) ?? []) await port.forget();
}

export const sendSerial = Effect.fn("Printer.serial")(function* (
  bytes: Uint8Array,
  options: PrinterConfig["serial"],
) {
  const serial = typeof navigator === "undefined" ? undefined : navigator.serial;
  if (!serial) {
    return yield* new PrinterError({
      transport: "serial",
      message:
        "Este navegador no soporta puertos serie. Usá Chrome o Edge, o la aplicación de escritorio.",
    });
  }
  const granted = yield* deviceOperation(
    "serial",
    "No se pudieron consultar los puertos serie.",
    () => serial.getPorts(),
  );
  const port =
    granted[0] ??
    (yield* deviceOperation("serial", "No se seleccionó ningún puerto serie.", () =>
      serial.requestPort(),
    ));
  yield* Effect.acquireRelease(
    deviceOperation(
      "serial",
      "No se pudo abrir el puerto serie. Cerrá otros programas que lo estén " +
        "usando (en Linux el usuario tiene que estar en el grupo dialout).",
      () => port.open({ baudRate: options.baudRate, flowControl: options.flowControl }),
    ),
    () => cleanup(() => port.close()),
  );
  const writable = port.writable;
  if (!writable) {
    return yield* new PrinterError({
      transport: "serial",
      message: "El puerto serie no acepta escritura.",
    });
  }
  const writer = yield* Effect.acquireRelease(
    Effect.try({
      try: () => writable.getWriter(),
      catch: (cause) =>
        new PrinterError({
          transport: "serial",
          message: "El puerto serie no acepta escritura.",
          cause,
        }),
    }),
    (writer, exit) =>
      Effect.gen(function* () {
        // A failed write leaves the stream locked and prevents closing the port.
        if (Exit.isFailure(exit)) yield* cleanup(() => writer.abort());
        writer.releaseLock();
      }),
  );
  yield* deviceOperation(
    "serial",
    "La impresora dejó de recibir datos por el puerto serie. Revisá el cable, el papel y la velocidad.",
    async () => {
      await writer.write(bytes);
      // Closing the stream waits until the last byte has left for the wire.
      await writer.close();
    },
  );
}, Effect.scoped);

export function printSerial(
  bytes: Uint8Array,
  options: PrinterConfig["serial"],
): Promise<void> {
  return Effect.runPromise(sendSerial(bytes, options));
}
