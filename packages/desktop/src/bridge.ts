/**
 * What the shell adds to the page, as `window.arcaDesktop`. This file is the
 * contract between the two sides and imports nothing from Electron, so the
 * web code (`@arca-sdk/print`) can use its types and find out whether it is
 * running inside the shell.
 *
 * The page is remote content, so the bridge stays as narrow as the feature:
 * it can send bytes to a printer on the local network and nothing else.
 */
export interface DesktopBridge {
  /**
   * Sends `data` as is to a printer listening on a raw TCP port (9100). The
   * first job for a host and port asks the operator, in a native dialog the
   * page cannot answer, whether that is their printer.
   */
  printTcp(job: TcpPrintJob): Promise<void>;
  /**
   * Drops every printer the shell remembers (USB, serial and network), so
   * the next print asks again. The page cannot do this on its own: the
   * shell's record is what re-grants a device the page has forgotten.
   */
  forgetPrinters(): Promise<void>;
}

export interface TcpPrintJob {
  host: string;
  port: number;
  data: Uint8Array;
}

export const DESKTOP_BRIDGE_KEY = "arcaDesktop";
export const PRINT_TCP_CHANNEL = "arca-desktop:print-tcp";
export const FORGET_PRINTERS_CHANNEL = "arca-desktop:forget-printers";

/** The raw printing port of practically every network printer. */
export const DEFAULT_PRINTER_PORT = 9100;
/** A receipt is a few KB; a megabyte is already something else. */
export const MAX_PRINT_BYTES = 1024 * 1024;

/** The bridge, or `undefined` in a browser (and during SSR). */
export function getDesktopBridge(): DesktopBridge | undefined {
  // `globalThis` rather than `window`: this file also compiles for the main
  // process, which has no DOM types.
  return (globalThis as unknown as Record<string, DesktopBridge | undefined>)[
    DESKTOP_BRIDGE_KEY
  ];
}

/**
 * Whether `host` is an IPv4 address of a private network (10/8, 172.16/12,
 * 192.168/16) or link-local (169.254/16). The bridge only connects to
 * those: a printer lives on the shop's network, and a page that could open
 * sockets to any host would be a tunnel out of the browser sandbox.
 */
export function isPrivateIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((octet) => octet > 255)) return false;
  const [a = 0, b = 0] = octets;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

export function isValidPort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535;
}

/**
 * Why a job cannot be sent, in the operator's language, or `null` if it can.
 * Runs on both sides: the page gives the message early, and the main process
 * checks again because it cannot take the page's word for it.
 */
export function tcpPrintJobError(job: {
  host: unknown;
  port: unknown;
  byteLength: unknown;
}): string | null {
  if (typeof job.host !== "string" || !isPrivateIpv4(job.host)) {
    return "La dirección de la impresora tiene que ser una IP de la red local (por ejemplo 192.168.0.50).";
  }
  if (!isValidPort(job.port)) {
    return "El puerto de la impresora tiene que ser un número entre 1 y 65535.";
  }
  if (typeof job.byteLength !== "number" || job.byteLength === 0) {
    return "No hay nada para imprimir.";
  }
  if (job.byteLength > MAX_PRINT_BYTES) {
    return "El comprobante es demasiado grande para enviarlo a la impresora.";
  }
  return null;
}
