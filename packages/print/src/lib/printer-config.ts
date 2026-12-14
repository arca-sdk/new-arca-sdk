import {
  DEFAULT_PRINTER_PORT,
  isMacAddress,
  isPrivateIpv4,
  isValidPort,
} from "@arca-sdk/desktop/bridge";

/** How the ticket bytes reach the printer. */
export type PrinterTransport = "usb" | "serial" | "lan";

export const BAUD_RATES = [9600, 19200, 38400, 57600, 115200] as const;
export type BaudRate = (typeof BAUD_RATES)[number];
export type SerialFlowControl = "none" | "hardware";

/**
 * The printer of this computer. Every transport keeps its own fields, so
 * trying another one and coming back does not lose the IP already typed.
 */
export interface PrinterConfig {
  transport: PrinterTransport;
  serial: { baudRate: BaudRate; flowControl: SerialFlowControl };
  /**
   * `host` is where the printer was last reached. Its `mac` and `name` are
   * what the network said about it when it was picked from a search: shown
   * so the operator knows which box this is, since the desktop shell
   * follows the printer by MAC when the router changes its address.
   */
  lan: { host: string; port: number; mac?: string; name?: string };
}

export const DEFAULT_PRINTER_CONFIG: PrinterConfig = {
  transport: "usb",
  // 9600 8N1 without handshake is how serial ticket printers leave the factory.
  serial: { baudRate: 9600, flowControl: "none" },
  lan: { host: "", port: DEFAULT_PRINTER_PORT },
};

/**
 * Per computer, like the paper width: two registers of the same shop have
 * different printers, so this does not belong in the account's settings.
 */
const STORAGE_KEY = "thermal-printer";

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

/** The config in a stored value; whatever is malformed falls back field by field. */
export function parsePrinterConfig(value: unknown): PrinterConfig {
  const saved = record(value);
  const serial = record(saved.serial);
  const lan = record(saved.lan);
  const fallback = DEFAULT_PRINTER_CONFIG;
  return {
    transport:
      saved.transport === "serial" || saved.transport === "lan"
        ? saved.transport
        : "usb",
    serial: {
      baudRate:
        BAUD_RATES.find((rate) => rate === serial.baudRate) ?? fallback.serial.baudRate,
      flowControl: serial.flowControl === "hardware" ? "hardware" : "none",
    },
    lan: {
      host: typeof lan.host === "string" ? lan.host.trim() : "",
      port: isValidPort(lan.port) ? lan.port : fallback.lan.port,
      ...(isMacAddress(lan.mac) ? { mac: lan.mac } : {}),
      ...(typeof lan.name === "string" && lan.name.trim() !== ""
        ? { name: lan.name.trim().slice(0, 80) }
        : {}),
    },
  };
}

/** What is missing before the LAN transport can print, or `null`. */
export function lanConfigError(lan: PrinterConfig["lan"]): string | null {
  if (lan.host === "") return "Falta la IP de la impresora.";
  if (!isPrivateIpv4(lan.host)) {
    return "La IP tiene que ser de la red local, por ejemplo 192.168.0.50.";
  }
  if (!isValidPort(lan.port)) return "El puerto tiene que estar entre 1 y 65535.";
  return null;
}

export function loadPrinterConfig(): PrinterConfig {
  if (typeof window === "undefined") return DEFAULT_PRINTER_CONFIG;
  try {
    return parsePrinterConfig(
      JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null"),
    );
  } catch {
    return DEFAULT_PRINTER_CONFIG;
  }
}

export function savePrinterConfig(config: PrinterConfig): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
}
