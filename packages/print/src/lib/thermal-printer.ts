/**
 * Sends ESC/POS bytes to this computer's ticket printer, over whichever
 * connection was chosen in the printer settings (USB unless told otherwise).
 */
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

/** Makes the next USB or serial print ask which device to use. */
export async function forgetPrinters(): Promise<void> {
  await Promise.all([forgetUsbPrinters(), forgetSerialPrinters()]);
}
