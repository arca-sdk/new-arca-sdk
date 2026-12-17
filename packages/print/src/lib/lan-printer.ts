/**
 * Network transport for ESC/POS printers listening on a raw TCP port (9100).
 * A web page cannot open sockets, so this one only exists inside the desktop
 * app, which does it on the page's behalf (`@arca-sdk/desktop/bridge`).
 */
import { getDesktopBridge } from "@arca-sdk/desktop/bridge";
import * as Effect from "effect/Effect";
import { PrinterError } from "./printer-error";
import { lanConfigError, type PrinterConfig } from "./printer-config";

export function isLanPrintingSupported(): boolean {
  return getDesktopBridge() !== undefined;
}

export const sendLan = Effect.fn("Printer.lan")(function* (
  bytes: Uint8Array,
  options: PrinterConfig["lan"],
) {
  const bridge = getDesktopBridge();
  if (!bridge) {
    return yield* new PrinterError({
      transport: "lan",
      message:
        "Imprimir por red solo funciona en la aplicación de escritorio. " +
        "Elegí otra conexión en la configuración de la impresora.",
    });
  }
  const problem = lanConfigError(options);
  if (problem) return yield* new PrinterError({ transport: "lan", message: problem });
  yield* Effect.tryPromise({
    try: () => bridge.printTcp({ host: options.host, port: options.port, data: bytes }),
    catch: (cause) => {
      // Electron prefixes what the main process threw with its own wording.
      const message = cause instanceof Error ? cause.message : String(cause);
      return new PrinterError({
        transport: "lan",
        message: message.replace(/^Error invoking remote method '[^']*': (Error: )?/, ""),
        cause,
      });
    },
  });
});

export function printLan(bytes: Uint8Array, options: PrinterConfig["lan"]): Promise<void> {
  return Effect.runPromise(sendLan(bytes, options));
}
