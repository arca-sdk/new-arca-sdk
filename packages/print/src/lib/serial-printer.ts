/// <reference path="./webserial.d.ts" />
/**
 * Web Serial transport for ESC/POS printers on an RS-232 port or a USB-serial
 * adapter. Works in Chrome and Edge over HTTPS/localhost and in the desktop
 * app; the first print opens the port chooser and later prints reuse the
 * already-authorized port.
 */
import type { PrinterConfig } from "./printer-config";

export function isWebSerialSupported(): boolean {
  return typeof navigator !== "undefined" && navigator.serial !== undefined;
}

async function pickPort(serial: Serial): Promise<SerialPort> {
  const granted = await serial.getPorts();
  if (granted[0]) return granted[0];
  try {
    return await serial.requestPort();
  } catch (error) {
    throw new Error("No se seleccionó ningún puerto serie.", { cause: error });
  }
}

/** Gives back every authorized port, so the next print asks again. */
export async function forgetSerialPrinters(): Promise<void> {
  const serial = typeof navigator === "undefined" ? undefined : navigator.serial;
  for (const port of (await serial?.getPorts()) ?? []) await port.forget();
}

export async function printSerial(
  bytes: Uint8Array,
  options: PrinterConfig["serial"],
): Promise<void> {
  const serial = typeof navigator === "undefined" ? undefined : navigator.serial;
  if (!serial) {
    throw new Error(
      "Este navegador no soporta puertos serie. Usá Chrome o Edge, o la aplicación de escritorio.",
    );
  }

  const port = await pickPort(serial);
  try {
    await port.open({
      baudRate: options.baudRate,
      flowControl: options.flowControl,
    });
  } catch (error) {
    throw new Error(
      "No se pudo abrir el puerto serie. Cerrá otros programas que lo estén " +
        "usando (en Linux el usuario tiene que estar en el grupo dialout).",
      { cause: error },
    );
  }
  try {
    if (!port.writable) throw new Error("El puerto serie no acepta escritura.");
    const writer = port.writable.getWriter();
    try {
      await writer.write(bytes);
      // Closing the stream (rather than just releasing it) waits until the
      // last byte left for the wire; at 9600 baud that takes a moment.
      await writer.close();
    } catch (error) {
      // A failed write leaves the stream locked, and a locked port refuses
      // to close: it would stay open and fail every print after this one.
      await writer.abort().catch(() => {});
      throw new Error(
        "La impresora dejó de recibir datos por el puerto serie. Revisá el cable, el papel y la velocidad.",
        { cause: error },
      );
    } finally {
      writer.releaseLock();
    }
  } finally {
    await port.close().catch(() => {});
  }
}
