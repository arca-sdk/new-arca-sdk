/**
 * Sends ESC/POS bytes to this computer's ticket printer, over whichever
 * connection was chosen in the printer settings (USB unless told otherwise).
 */
import { getDesktopBridge } from "@arca-sdk/desktop/bridge";
import { printLan } from "./lan-printer";
import { loadPrinterConfig, type PrinterConfig } from "./printer-config";
import { forgetSerialPrinters, printSerial } from "./serial-printer";
import { forgetUsbPrinters, printUsb } from "./usb-printer";

/** The print being sent; the next one starts once it is over (see printRaw). */
let printing: Promise<unknown> = Promise.resolve();

/**
 * Longest a print waits for the one before it. A printer out of paper or
 * with its cover open can leave a USB or serial write hanging for good;
 * past this, the next ticket is sent anyway rather than never.
 */
const QUEUE_WAIT_MS = 30_000;

/**
 * Prints one ticket. Tickets asked for together (an exchange's nota de
 * crédito and its factura) go out one after the other, in the order they
 * were asked for: two jobs at once would fight over the same device.
 */
export function printRaw(
  bytes: Uint8Array,
  config: PrinterConfig = loadPrinterConfig(),
): Promise<void> {
  const job = printing.then(() => send(bytes, config));
  // The wait counts from when this print starts, not from when it was
  // asked for: counted from the request, every ticket queued behind a
  // stuck one would give up on it at the same moment and start together.
  printing = printing
    .then(() => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const gaveUp = new Promise((resolve) => {
        timer = setTimeout(resolve, QUEUE_WAIT_MS);
      });
      return Promise.race([job, gaveUp]).finally(() => clearTimeout(timer));
    })
    .catch(() => {});
  return job;
}

async function send(bytes: Uint8Array, config: PrinterConfig): Promise<void> {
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
