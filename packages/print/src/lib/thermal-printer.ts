/**
 * Sends ESC/POS bytes to this computer's ticket printer, over whichever
 * connection was chosen in the printer settings (USB unless told otherwise).
 */
import { getDesktopBridge } from "@arca-sdk/desktop/bridge";
import { printLan } from "./lan-printer";
import { loadPrinterConfig, type PrinterConfig } from "./printer-config";
import { forgetSerialPrinters, printSerial } from "./serial-printer";
import { forgetUsbPrinters, printUsb } from "./usb-printer";

export async function printRaw(
  bytes: Uint8Array,
  config: PrinterConfig = loadPrinterConfig(),
): Promise<void> {
  switch (config.transport) {
    case "serial":
      return printSerial(bytes, config.serial);
    case "lan":
      return printLan(bytes, config.lan);
    case "usb":
      return printUsb(bytes);
  }
}

/**
 * Makes the next print ask which printer to use. In the desktop app the
 * shell goes first: it keeps its own record of the chosen printer, and
 * while that stands it grants the same device right back.
 */
export async function forgetPrinters(): Promise<void> {
  // Optional call: a shell older than this page has no such method yet.
  await getDesktopBridge()?.forgetPrinters?.();
  await Promise.all([forgetUsbPrinters(), forgetSerialPrinters()]);
}
