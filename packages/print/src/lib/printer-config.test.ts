import { describe, expect, it } from "vitest";
import {
  DEFAULT_PRINTER_CONFIG,
  lanConfigError,
  parsePrinterConfig,
} from "./printer-config";

describe("parsePrinterConfig", () => {
  it("prints over USB until told otherwise", () => {
    expect(parsePrinterConfig(null)).toEqual(DEFAULT_PRINTER_CONFIG);
    expect(parsePrinterConfig({ transport: "bluetooth" }).transport).toBe("usb");
  });

  it("keeps what is valid and replaces what is not, field by field", () => {
    expect(
      parsePrinterConfig({
        transport: "lan",
        serial: { baudRate: 1234, flowControl: "hardware" },
        lan: { host: " 192.168.0.50 ", port: 0 },
      }),
    ).toEqual({
      transport: "lan",
      serial: { baudRate: 9600, flowControl: "hardware" },
      lan: { host: "192.168.0.50", port: 9100 },
    });
  });
});

describe("lanConfigError", () => {
  it("asks for a printer on the local network", () => {
    expect(lanConfigError({ host: "", port: 9100 })).toMatch(/Falta/);
    expect(lanConfigError({ host: "8.8.8.8", port: 9100 })).toMatch(/red local/);
    expect(lanConfigError({ host: "192.168.0.50", port: 9100 })).toBeNull();
  });
});
