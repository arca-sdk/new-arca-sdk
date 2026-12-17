/// <reference path="./webusb.d.ts" />
/**
 * WebUSB transport for ESC/POS printers: pick the device, claim the printer
 * interface and push raw bytes to its bulk OUT endpoint. Requires Chrome or
 * Edge over HTTPS/localhost; the first print opens the browser device chooser
 * and later prints reuse the already-authorized device.
 */

import * as Effect from "effect/Effect";
import { cleanup, deviceOperation, PrinterError } from "./printer-error";

const CHUNK_SIZE = 16 * 1024;

/**
 * Gives back every authorized device, so the next print opens the chooser
 * again: the way to move to another printer.
 */
export async function forgetUsbPrinters(): Promise<void> {
  const usb = typeof navigator === "undefined" ? undefined : navigator.usb;
  for (const device of (await usb?.getDevices()) ?? []) await device.forget();
}

export function isWebUsbSupported(): boolean {
  return typeof navigator !== "undefined" && navigator.usb !== undefined;
}

function findBulkOut(device: USBDevice) {
  let fallback: { iface: number; endpoint: number } | undefined;
  for (const iface of device.configuration?.interfaces ?? []) {
    const alternate = iface.alternate ?? iface.alternates[0];
    if (!alternate) continue;
    const out = alternate.endpoints.find(
      (endpoint) => endpoint.direction === "out" && endpoint.type === "bulk",
    );
    if (!out) continue;
    const found = { iface: iface.interfaceNumber, endpoint: out.endpointNumber };
    // USB class 7 is "printer"; prefer it over other bulk-capable interfaces.
    if (alternate.interfaceClass === 7) return found;
    fallback ??= found;
  }
  return fallback;
}

export const sendUsb = Effect.fn("Printer.usb")(function* (bytes: Uint8Array) {
  const usb = typeof navigator === "undefined" ? undefined : navigator.usb;
  if (!usb) {
    return yield* new PrinterError({
      transport: "usb",
      message: "Este navegador no soporta WebUSB. Usá Chrome o Edge sobre HTTPS o localhost.",
    });
  }
  const paired = yield* deviceOperation(
    "usb",
    "No se pudieron consultar las impresoras USB.",
    () => usb.getDevices(),
  );
  const device =
    paired[0] ??
    (yield* deviceOperation("usb", "No se seleccionó ninguna impresora.", () =>
      usb.requestDevice({ filters: [] }),
    ));
  yield* Effect.acquireRelease(
    deviceOperation("usb", "No se pudo abrir la impresora USB.", () => device.open()),
    () => cleanup(() => device.close()),
  );
  if (!device.configuration) {
    yield* deviceOperation("usb", "No se pudo configurar la impresora USB.", () =>
      device.selectConfiguration(1),
    );
  }
  const out = findBulkOut(device);
  if (!out) {
    return yield* new PrinterError({
      transport: "usb",
      message: "El dispositivo elegido no expone un endpoint de impresión (bulk OUT).",
    });
  }
  yield* Effect.acquireRelease(
    deviceOperation(
      "usb",
      "No se pudo tomar control de la impresora. Cerrá otros programas que " +
        "la estén usando (en Linux puede hacer falta liberar el driver usblp " +
        "o agregar una regla udev).",
      () => device.claimInterface(out.iface),
    ),
    () => cleanup(() => device.releaseInterface(out.iface)),
  );
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    const result = yield* deviceOperation(
      "usb",
      "La impresora dejó de recibir datos por USB.",
      () => device.transferOut(out.endpoint, bytes.slice(offset, offset + CHUNK_SIZE)),
    );
    if (result.status !== "ok") {
      return yield* new PrinterError({
        transport: "usb",
        message: `La impresora rechazó los datos (${result.status}).`,
      });
    }
  }
}, Effect.scoped);

export function printUsb(bytes: Uint8Array): Promise<void> {
  return Effect.runPromise(sendUsb(bytes));
}
