/// <reference path="./webusb.d.ts" />
/**
 * WebUSB transport for ESC/POS printers: pick the device, claim the printer
 * interface and push raw bytes to its bulk OUT endpoint. Requires Chrome or
 * Edge over HTTPS/localhost; the first print opens the browser device chooser
 * and later prints reuse the already-authorized device.
 */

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

function findBulkOut(device: USBDevice): { iface: number; endpoint: number } {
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
  if (!fallback) {
    throw new Error(
      "El dispositivo elegido no expone un endpoint de impresión (bulk OUT).",
    );
  }
  return fallback;
}

async function pickDevice(usb: USB): Promise<USBDevice> {
  const paired = await usb.getDevices();
  if (paired[0]) return paired[0];
  try {
    return await usb.requestDevice({ filters: [] });
  } catch (error) {
    throw new Error("No se seleccionó ninguna impresora.", { cause: error });
  }
}

export async function printUsb(bytes: Uint8Array): Promise<void> {
  const usb = typeof navigator === "undefined" ? undefined : navigator.usb;
  if (!usb) {
    throw new Error(
      "Este navegador no soporta WebUSB. Usá Chrome o Edge sobre HTTPS o localhost.",
    );
  }

  const device = await pickDevice(usb);
  await device.open();
  try {
    if (!device.configuration) await device.selectConfiguration(1);
    const { iface, endpoint } = findBulkOut(device);
    try {
      await device.claimInterface(iface);
    } catch (error) {
      throw new Error(
        "No se pudo tomar control de la impresora. Cerrá otros programas que " +
          "la estén usando (en Linux puede hacer falta liberar el driver usblp " +
          "o agregar una regla udev).",
        { cause: error },
      );
    }
    try {
      for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
        const result = await device.transferOut(
          endpoint,
          bytes.slice(offset, offset + CHUNK_SIZE),
        );
        if (result.status !== "ok") {
          throw new Error(`La impresora rechazó los datos (${result.status}).`);
        }
      }
    } finally {
      await device.releaseInterface(iface).catch(() => {});
    }
  } finally {
    await device.close().catch(() => {});
  }
}
