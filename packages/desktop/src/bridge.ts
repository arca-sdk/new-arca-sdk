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
   *
   * Resolves with the address that took the job. That is `job.host` unless
   * the router gave the printer another address since: the shell knows the
   * printer by its MAC and looks for it on the network when the address
   * stops answering, so the page can keep up. A shell older than this
   * contract resolves with nothing.
   */
  printTcp(job: TcpPrintJob): Promise<TcpPrintResult | undefined>;
  /**
   * Drops every printer the shell remembers (USB, serial and network), so
   * the next print asks again. The page cannot do this on its own: the
   * shell's record is what re-grants a device the page has forgotten.
   */
  forgetPrinters(): Promise<void>;
  /**
   * Every device on the local network listening on `port`, with what the
   * network says about each: the hardware (MAC) address and, when the
   * printer announces one, a name. Takes a couple of seconds. Missing on a
   * shell older than this contract.
   */
  findLanPrinters(port: number): Promise<LanPrinterCandidate[]>;
  /**
   * Prints a slip saying "Soy la impresora <address>" on a printer that the
   * last `findLanPrinters` found, so the operator can tell two identical
   * printers apart. Missing on a shell older than this contract.
   */
  identifyLanPrinter(host: string, port: number): Promise<void>;
}

export interface TcpPrintJob {
  host: string;
  port: number;
  /**
   * The MAC the page expects at `host`, from a `findLanPrinters` pick. Until
   * the shell has learned the printer's MAC for itself, a job is refused
   * when the address holds another device, rather than printed there and
   * that device taken for the printer. The shell never goes looking for
   * this MAC: the page's word is not the operator's.
   */
  mac?: string;
  data: Uint8Array;
}

export interface TcpPrintResult {
  /** The address that took the job. */
  host: string;
}

export interface LanPrinterCandidate {
  host: string;
  port: number;
  /** `aa:bb:cc:dd:ee:ff`; missing when the network gave no answer. */
  mac?: string;
  /** The name the printer announces (mDNS) or registered with the router. */
  name?: string;
}

export const DESKTOP_BRIDGE_KEY = "arcaDesktop";
export const PRINT_TCP_CHANNEL = "arca-desktop:print-tcp";
export const FORGET_PRINTERS_CHANNEL = "arca-desktop:forget-printers";
export const FIND_LAN_PRINTERS_CHANNEL = "arca-desktop:find-lan-printers";
export const IDENTIFY_LAN_PRINTER_CHANNEL = "arca-desktop:identify-lan-printer";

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
 * A hardware address as this code writes it everywhere: six lower-case hex
 * pairs joined by colons. The operating systems write it three ways (dashes
 * on Windows, unpadded on macOS), hence `normalizeMac`.
 */
export function isMacAddress(value: unknown): value is string {
  return typeof value === "string" && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(value);
}

/**
 * `value` in the form `isMacAddress` accepts, or `undefined` if it is not a
 * hardware address or is one that names no device (all zeros, broadcast).
 */
export function normalizeMac(value: string): string | undefined {
  const parts = value.trim().toLowerCase().split(/[:-]/);
  if (parts.length !== 6 || parts.some((part) => !/^[0-9a-f]{1,2}$/.test(part))) {
    return undefined;
  }
  const mac = parts.map((part) => part.padStart(2, "0")).join(":");
  if (mac === "00:00:00:00:00:00" || mac === "ff:ff:ff:ff:ff:ff") return undefined;
  return mac;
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
