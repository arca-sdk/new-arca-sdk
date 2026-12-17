/**
 * Sends ESC/POS bytes to this computer's ticket printer, over whichever
 * connection was chosen in the printer settings (USB unless told otherwise).
 */
import { getDesktopBridge } from "@arca-sdk/desktop/bridge";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import { sendLan } from "./lan-printer";
import { loadPrinterConfig, type PrinterConfig } from "./printer-config";
import { forgetSerialPrinters, sendSerial } from "./serial-printer";
import { forgetUsbPrinters, sendUsb } from "./usb-printer";

const printer = Semaphore.makeUnsafe(1);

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
  return Effect.runPromise(
    Effect.gen(function* () {
      const job = yield* Effect.forkChild(send(bytes, config));
      // Start the deadline only after acquiring the printer. Timing out the
      // wait frees the next ticket while the original caller still gets the
      // actual result of this job, however late it arrives.
      yield* Fiber.await(job).pipe(Effect.timeoutOption(QUEUE_WAIT_MS));
      return job;
    }).pipe(printer.withPermit, Effect.flatMap(Fiber.join)),
  );
}

function send(bytes: Uint8Array, config: PrinterConfig) {
  switch (config.transport) {
    case "serial":
      return sendSerial(bytes, config.serial);
    case "lan":
      return sendLan(bytes, config.lan);
    case "usb":
      return sendUsb(bytes);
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
