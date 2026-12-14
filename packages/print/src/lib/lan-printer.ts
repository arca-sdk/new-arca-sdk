/**
 * Network transport for ESC/POS printers listening on a raw TCP port (9100).
 * A web page cannot open sockets, so this one only exists inside the desktop
 * app, which does it on the page's behalf (`@arca-sdk/desktop/bridge`).
 */
import {
  getDesktopBridge,
  type LanPrinterCandidate,
} from "@arca-sdk/desktop/bridge";
import {
  lanConfigError,
  loadPrinterConfig,
  savePrinterConfig,
  type PrinterConfig,
} from "./printer-config";

export function isLanPrintingSupported(): boolean {
  return getDesktopBridge() !== undefined;
}

/** Whether the shell can list the printers on the network (a newer shell). */
export function isLanSearchSupported(): boolean {
  return typeof getDesktopBridge()?.findLanPrinters === "function";
}

// Electron prefixes what the main process threw with its own wording.
function unwrap(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(message.replace(/^Error invoking remote method '[^']*': (Error: )?/, ""), {
    cause: error,
  });
}

function requireBridge() {
  const bridge = getDesktopBridge();
  if (!bridge) {
    throw new Error(
      "Imprimir por red solo funciona en la aplicación de escritorio. " +
        "Elegí otra conexión en la configuración de la impresora.",
    );
  }
  return bridge;
}

export async function printLan(
  bytes: Uint8Array,
  options: PrinterConfig["lan"],
): Promise<void> {
  const bridge = requireBridge();
  const problem = lanConfigError(options);
  if (problem) throw new Error(problem);
  let result;
  try {
    result = await bridge.printTcp({
      host: options.host,
      port: options.port,
      ...(options.mac ? { mac: options.mac } : {}),
      data: bytes,
    });
  } catch (error) {
    throw unwrap(error);
  }
  // The shell found the printer at another address (the router moved it):
  // remember that one, so the next job goes straight there. Only if the
  // stored config still names the printer this job went to (address, port
  // and MAC alike); the operator may have picked another one meanwhile.
  const moved = result?.host;
  if (moved && moved !== options.host) {
    const stored = loadPrinterConfig();
    if (
      stored.lan.host === options.host &&
      stored.lan.port === options.port &&
      stored.lan.mac === options.mac
    ) {
      savePrinterConfig({ ...stored, lan: { ...stored.lan, host: moved } });
    }
  }
}

/** Every printer on the network listening on `port`; takes a few seconds. */
export async function findLanPrinters(port: number): Promise<LanPrinterCandidate[]> {
  const bridge = requireBridge();
  try {
    return await bridge.findLanPrinters(port);
  } catch (error) {
    throw unwrap(error);
  }
}

/** Prints "Soy la impresora …" on one of the printers the last search found. */
export async function identifyLanPrinter(host: string, port: number): Promise<void> {
  const bridge = requireBridge();
  try {
    await bridge.identifyLanPrinter(host, port);
  } catch (error) {
    throw unwrap(error);
  }
}
