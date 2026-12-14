import net from "node:net";
import { ipcMain } from "electron";
import {
  FIND_LAN_PRINTERS_CHANNEL,
  FORGET_PRINTERS_CHANNEL,
  IDENTIFY_LAN_PRINTER_CHANNEL,
  isMacAddress,
  isPrivateIpv4,
  isValidPort,
  PRINT_TCP_CHANNEL,
  tcpPrintJobError,
  type LanPrinterCandidate,
  type TcpPrintResult,
} from "./bridge.ts";
import {
  afterLanPrint,
  lanPrinterTarget,
  type LanPrinterRecord,
} from "./lan-record.ts";
import {
  findHostByMac,
  findLanPrinters,
  identificationTicket,
  macOf,
} from "./printer-finder.ts";

const CONNECT_TIMEOUT_MS = 5_000;
/** A printer out of paper stops reading; do not wait on it forever. */
const SEND_TIMEOUT_MS = 20_000;

/** Nothing (or nothing listening) at the address: the printer may have moved. */
export class PrinterUnreachableError extends Error {}
/** Something else answers at the address now: the printer has moved. */
export class PrinterMovedError extends Error {}

function describe(error: NodeJS.ErrnoException, target: string): Error {
  switch (error.code) {
    case "ECONNREFUSED":
      return new PrinterUnreachableError(
        `La impresora ${target} rechazó la conexión. Revisá el puerto (suele ser 9100).`,
      );
    case "EHOSTUNREACH":
    case "ENETUNREACH":
    case "EHOSTDOWN":
    case "ETIMEDOUT":
      return new PrinterUnreachableError(
        `No hay camino hasta la impresora ${target}. Revisá la IP y que esté en la misma red.`,
      );
    case "ECONNRESET":
    case "EPIPE":
      return new Error(`La impresora ${target} cortó la conexión mientras se imprimía.`);
    default:
      return new Error(`No se pudo imprimir en ${target}: ${error.message}`);
  }
}

/**
 * Opens a socket, writes the job and waits until the printer took all of
 * it. `beforeSend` runs once connected and may throw to call the job off
 * (nothing has been written yet).
 */
export function sendToTcpPrinter(
  host: string,
  port: number,
  data: Uint8Array,
  beforeSend?: () => Promise<void>,
): Promise<void> {
  const target = `${host}:${port}`;
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let settled = false;
    // A clean close only means "all taken" once the job has been written;
    // before that it is the printer hanging up on an empty connection.
    let writing = false;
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
        new PrinterUnreachableError(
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
      (beforeSend?.() ?? Promise.resolve()).then(
        // `end` flushes the job and closes our side; "close" is the printer
        // (or the network) confirming there is nothing left in flight.
        () => {
          if (settled) return;
          writing = true;
          socket.end(data);
        },
        (error: unknown) => finish(error instanceof Error ? error : new Error(String(error))),
      );
    });
    socket.once("close", (hadError) => {
      if (hadError) return;
      finish(
        writing
          ? undefined
          : new Error(`La impresora ${target} cerró la conexión antes de recibir el ticket.`),
      );
    });
    socket.once("error", (error) => finish(describe(error, target)));
  });
}

/** The network side of `printToLanPrinter`, replaceable in tests. */
export interface LanPrinterNetwork {
  send: typeof sendToTcpPrinter;
  macOf: typeof macOf;
  findHostByMac: typeof findHostByMac;
}

const realNetwork: LanPrinterNetwork = { send: sendToTcpPrinter, macOf, findHostByMac };

/**
 * Prints a job the page addressed to `host` on the operator's printer, which
 * is at `host` unless the router moved it. Once the printer's MAC is known,
 * an address that does not answer, or answers with another MAC, is not the
 * printer, and the printer is looked for on the network by its MAC instead.
 * Every write, there or at the address found, is preceded by that MAC check
 * on a neighbour table the connection itself just refreshed.
 *
 * Before the MAC is known, `expectedMac` (what the page saw at the address
 * when the operator picked the printer) only serves to refuse an address
 * that meanwhile went to another device; the shell does not look for a MAC
 * it did not read itself.
 *
 * Resolves with the address that took the job and the record to keep.
 */
export async function printToLanPrinter(
  input: {
    host: string;
    port: number;
    data: Uint8Array;
    record: LanPrinterRecord;
    expectedMac?: string;
  },
  network: LanPrinterNetwork = realNetwork,
): Promise<{ usedHost: string; record: LanPrinterRecord }> {
  const { host, port, data, record } = input;
  const target = lanPrinterTarget(record, host);
  let seenMac: string | undefined;
  // Runs once connected, before anything is written. A connection only
  // succeeds if the frames reached the device that holds the address, and
  // frames go to whatever MAC the neighbour table has for it, so a table
  // read after the connection names the device that answered (a stale
  // entry would have sent the frames to a device that drops them). No
  // entry means the table could not be read, or the address is not a
  // neighbour (the printer is behind a router, where the operator put it):
  // nothing to compare against, and refusing to print over a
  // table-reading problem would leave the register without tickets.
  const verify = (address: string) => async () => {
    seenMac = await network.macOf(address);
    if (!seenMac) return;
    if (record.mac && seenMac !== record.mac) {
      throw new PrinterMovedError(
        `En ${address}:${port} ahora hay otro equipo, no la impresora de tickets.`,
      );
    }
    if (!record.mac && input.expectedMac && seenMac !== input.expectedMac) {
      throw new Error(
        `En ${address}:${port} hay otro equipo, no la impresora elegida (MAC ${input.expectedMac}). ` +
          "Buscala de nuevo en la configuración de la impresora.",
      );
    }
  };
  try {
    await network.send(target, port, data, verify(target));
    return {
      usedHost: target,
      record: afterLanPrint(record, { host, usedHost: target, mac: seenMac }),
    };
  } catch (error) {
    const lost =
      error instanceof PrinterUnreachableError || error instanceof PrinterMovedError;
    if (!lost || !record.mac) throw error;
    const found = await network.findHostByMac(record.mac, port);
    if (!found || found === target) {
      throw new Error(
        `${error.message} Tampoco se la encontró en otra dirección de la red: revisá que esté encendida y conectada.`,
      );
    }
    await network.send(found, port, data, verify(found));
    return {
      usedHost: found,
      record: afterLanPrint(record, { host, usedHost: found, mac: record.mac }),
    };
  }
}

/**
 * One sweep of the network at a time, however often the button is pressed:
 * a search for the port already being searched joins it, a search for
 * another port waits its turn and then runs, so nobody gets the answer to
 * somebody else's question.
 */
export function oneSearchAtATime<T>(
  find: (port: number) => Promise<T>,
): (port: number) => Promise<T> {
  let current: { port: number; result: Promise<T> } | null = null;
  return (port) => {
    if (current?.port !== port) {
      const result = current
        ? current.result.then(
            () => find(port),
            () => find(port),
          )
        : find(port);
      const own = { port, result };
      current = own;
      void result.finally(() => {
        if (current === own) current = null;
      }).catch(() => {});
    }
    return current.result;
  };
}

/**
 * Prints the identification slip on `candidate`. The search that found it
 * may be minutes old, so once connected the address is checked against the
 * MAC the search saw there; a candidate the search could not put a MAC to
 * goes unverified, as does an address the table cannot name.
 */
export async function sendIdentification(
  candidate: LanPrinterCandidate,
  network: Pick<LanPrinterNetwork, "send" | "macOf"> = realNetwork,
): Promise<void> {
  await network.send(candidate.host, candidate.port, identificationTicket(candidate), async () => {
    if (!candidate.mac) return;
    const seen = await network.macOf(candidate.host);
    if (seen && seen !== candidate.mac) {
      throw new Error(
        `En ${candidate.host}:${candidate.port} ahora hay otro equipo, no el que encontró la búsqueda. Volvé a buscar.`,
      );
    }
  });
}

/**
 * The main-process end of the bridge. Only the app's own top frame may use
 * it, whatever else the window happens to be showing, and even that frame
 * does not get to name the printer: the page is remote content, and a
 * tampered one could otherwise write to any device on the shop's network.
 * `approveLanPrinter` is the operator's say, asked and kept on this side;
 * an identification slip only goes to a printer this side found itself.
 */
export function setUpPrinterBridge(input: {
  appOrigin: string;
  approveLanPrinter: (host: string, port: number) => Promise<boolean>;
  lanPrinter: () => LanPrinterRecord | null;
  /**
   * Keeps what a print taught, provided the record it started from is still
   * the current one: a printer forgotten and approved again meanwhile is
   * not to inherit the old one's MAC.
   */
  rememberLanPrinter: (record: LanPrinterRecord, startedFrom: LanPrinterRecord | null) => void;
  forgetPrinters: () => void;
}): void {
  const assertAppFrame = (event: Electron.IpcMainInvokeEvent) => {
    const frame = event.senderFrame;
    if (!frame || frame.origin !== input.appOrigin || frame.parent !== null) {
      throw new Error("Esta página no puede usar la impresora.");
    }
  };

  ipcMain.handle(PRINT_TCP_CHANNEL, async (event, job: unknown): Promise<TcpPrintResult> => {
    assertAppFrame(event);
    const { host, port, mac, data } = (job ?? {}) as Record<string, unknown>;
    const bytes = data instanceof Uint8Array ? data : null;
    const problem = tcpPrintJobError({ host, port, byteLength: bytes?.byteLength });
    if (problem || !bytes) throw new Error(problem ?? "No hay nada para imprimir.");
    if (!(await input.approveLanPrinter(host as string, port as number))) {
      throw new Error("No se autorizó imprimir en esa impresora de red.");
    }
    const startedFrom = input.lanPrinter();
    const printed = await printToLanPrinter({
      host: host as string,
      port: port as number,
      data: bytes,
      record: startedFrom ?? { host: host as string, port: port as number },
      ...(isMacAddress(mac) ? { expectedMac: mac } : {}),
    });
    input.rememberLanPrinter(printed.record, startedFrom);
    return { host: printed.usedHost };
  });

  ipcMain.handle(FORGET_PRINTERS_CHANNEL, (event) => {
    assertAppFrame(event);
    input.forgetPrinters();
  });

  // What the last search found: the only printers a slip may go to. Gone
  // the moment a new search is asked for, and again when it starts: a slip
  // may not go by an answer that is being replaced.
  let found: LanPrinterCandidate[] = [];
  const search = oneSearchAtATime((port) => {
    found = [];
    return findLanPrinters(port).then((candidates) => (found = candidates));
  });

  ipcMain.handle(FIND_LAN_PRINTERS_CHANNEL, async (event, port: unknown) => {
    assertAppFrame(event);
    if (!isValidPort(port)) throw new Error("El puerto tiene que estar entre 1 y 65535.");
    found = [];
    return search(port);
  });

  ipcMain.handle(IDENTIFY_LAN_PRINTER_CHANNEL, async (event, host: unknown, port: unknown) => {
    assertAppFrame(event);
    const candidate = found.find(
      (one) => one.host === host && one.port === port && isPrivateIpv4(one.host),
    );
    if (!candidate) throw new Error("Esa impresora no está entre las encontradas. Volvé a buscar.");
    await sendIdentification(candidate);
  });
}
