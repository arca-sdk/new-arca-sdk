import net from "node:net";
import { ipcMain } from "electron";
import {
  FORGET_PRINTERS_CHANNEL,
  PRINT_TCP_CHANNEL,
  tcpPrintJobError,
} from "./bridge.ts";

const CONNECT_TIMEOUT_MS = 5_000;
/** A printer out of paper stops reading; do not wait on it forever. */
const SEND_TIMEOUT_MS = 20_000;

function describe(error: NodeJS.ErrnoException, target: string): string {
  switch (error.code) {
    case "ECONNREFUSED":
      return `La impresora ${target} rechazó la conexión. Revisá el puerto (suele ser 9100).`;
    case "EHOSTUNREACH":
    case "ENETUNREACH":
    case "EHOSTDOWN":
      return `No hay camino hasta la impresora ${target}. Revisá la IP y que esté en la misma red.`;
    case "ECONNRESET":
    case "EPIPE":
      return `La impresora ${target} cortó la conexión mientras se imprimía.`;
    default:
      return `No se pudo imprimir en ${target}: ${error.message}`;
  }
}

/** Opens a socket, writes the job and waits until the printer took all of it. */
export function sendToTcpPrinter(
  host: string,
  port: number,
  data: Uint8Array,
): Promise<void> {
  const target = `${host}:${port}`;
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    let timer = setTimeout(() => {
      finish(
        new Error(
          `La impresora ${target} no responde. Revisá que esté encendida y conectada a la red.`,
        ),
      );
    }, CONNECT_TIMEOUT_MS);

    socket.once("connect", () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        finish(
          new Error(
            `La impresora ${target} dejó de recibir datos. Revisá el papel y la tapa.`,
          ),
        );
      }, SEND_TIMEOUT_MS);
      // `end` flushes the job and closes our side; "close" is the printer
      // (or the network) confirming there is nothing left in flight.
      socket.end(data);
    });
    socket.once("close", (hadError) => {
      if (!hadError) finish();
    });
    socket.once("error", (error) => finish(new Error(describe(error, target))));
  });
}

/**
 * The main-process end of the bridge. Only the app's own top frame may use
 * it, whatever else the window happens to be showing, and even that frame
 * does not get to name the printer: the page is remote content, and a
 * tampered one could otherwise write to any device on the shop's network.
 * `approveLanPrinter` is the operator's say, asked and kept on this side.
 */
export function setUpPrinterBridge(input: {
  appOrigin: string;
  approveLanPrinter: (host: string, port: number) => Promise<boolean>;
  forgetPrinters: () => void;
}): void {
  const assertAppFrame = (event: Electron.IpcMainInvokeEvent) => {
    const frame = event.senderFrame;
    if (!frame || frame.origin !== input.appOrigin || frame.parent !== null) {
      throw new Error("Esta página no puede usar la impresora.");
    }
  };

  ipcMain.handle(PRINT_TCP_CHANNEL, async (event, job: unknown) => {
    assertAppFrame(event);
    const { host, port, data } = (job ?? {}) as Record<string, unknown>;
    const bytes = data instanceof Uint8Array ? data : null;
    const problem = tcpPrintJobError({ host, port, byteLength: bytes?.byteLength });
    if (problem || !bytes) throw new Error(problem ?? "No hay nada para imprimir.");
    if (!(await input.approveLanPrinter(host as string, port as number))) {
      throw new Error("No se autorizó imprimir en esa impresora de red.");
    }
    await sendToTcpPrinter(host as string, port as number, bytes);
  });

  ipcMain.handle(FORGET_PRINTERS_CHANNEL, (event) => {
    assertAppFrame(event);
    input.forgetPrinters();
  });
}
