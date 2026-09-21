/**
 * Network transport for ESC/POS printers listening on a raw TCP port (9100).
 * A web page cannot open sockets, so this one only exists inside the desktop
 * app, which does it on the page's behalf (`@arca-sdk/desktop/bridge`).
 */
import { getDesktopBridge } from "@arca-sdk/desktop/bridge";
import { lanConfigError, type PrinterConfig } from "./printer-config";

export function isLanPrintingSupported(): boolean {
  return getDesktopBridge() !== undefined;
}

export async function printLan(
  bytes: Uint8Array,
  options: PrinterConfig["lan"],
): Promise<void> {
  const bridge = getDesktopBridge();
  if (!bridge) {
    throw new Error(
      "Imprimir por red solo funciona en la aplicación de escritorio. " +
        "Elegí otra conexión en la configuración de la impresora.",
    );
  }
  const problem = lanConfigError(options);
  if (problem) throw new Error(problem);
  try {
    await bridge.printTcp({ host: options.host, port: options.port, data: bytes });
  } catch (error) {
    // Electron prefixes what the main process threw with its own wording.
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.replace(/^Error invoking remote method '[^']*': (Error: )?/, ""), {
      cause: error,
    });
  }
}
