import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DESKTOP_BRIDGE_KEY, type DesktopBridge } from "@arca-sdk/desktop/bridge";
import { printLan } from "./lan-printer";
import { loadPrinterConfig, savePrinterConfig } from "./printer-config";

const bytes = Uint8Array.from([1]);
const lan = { host: "192.168.0.50", port: 9100, mac: "00:11:62:aa:bb:cc" };

/** As much of a browser as the config needs: a window with a localStorage. */
function installWindow() {
  const items = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    clear: () => items.clear(),
  };
  (globalThis as unknown as Record<string, unknown>).window = { localStorage };
}

function installBridge(printTcp: DesktopBridge["printTcp"]) {
  (globalThis as unknown as Record<string, unknown>)[DESKTOP_BRIDGE_KEY] = {
    printTcp,
    forgetPrinters: vi.fn(),
    findLanPrinters: vi.fn(),
    identifyLanPrinter: vi.fn(),
  } satisfies DesktopBridge;
}

describe("printLan", () => {
  beforeEach(() => {
    installWindow();
    savePrinterConfig({
      transport: "lan",
      serial: { baudRate: 9600, flowControl: "none" },
      lan,
    });
  });
  afterEach(() => {
    delete (globalThis as unknown as Record<string, unknown>)[DESKTOP_BRIDGE_KEY];
    delete (globalThis as unknown as Record<string, unknown>).window;
  });

  it("keeps the address when the shell printed where it was told", async () => {
    installBridge(async () => ({ host: "192.168.0.50" }));
    await printLan(bytes, lan);
    expect(loadPrinterConfig().lan).toEqual(lan);
  });

  it("moves to the address the shell found the printer at", async () => {
    installBridge(async () => ({ host: "192.168.0.73" }));
    await printLan(bytes, lan);
    expect(loadPrinterConfig().lan).toEqual({ ...lan, host: "192.168.0.73" });
  });

  it("gets along with a shell that says nothing back", async () => {
    installBridge(async () => undefined);
    await printLan(bytes, lan);
    expect(loadPrinterConfig().lan).toEqual(lan);
  });

  it("leaves a printer the operator changed meanwhile alone", async () => {
    installBridge(async () => {
      savePrinterConfig({
        transport: "lan",
        serial: { baudRate: 9600, flowControl: "none" },
        lan: { host: "10.0.0.9", port: 9100 },
      });
      return { host: "192.168.0.73" };
    });
    await printLan(bytes, lan);
    expect(loadPrinterConfig().lan).toEqual({ host: "10.0.0.9", port: 9100 });
  });

  it("leaves another printer picked at the same address alone", async () => {
    installBridge(async () => {
      savePrinterConfig({
        transport: "lan",
        serial: { baudRate: 9600, flowControl: "none" },
        lan: { host: "192.168.0.50", port: 9100, mac: "de:ad:be:ef:00:01" },
      });
      return { host: "192.168.0.73" };
    });
    await printLan(bytes, lan);
    expect(loadPrinterConfig().lan).toEqual({
      host: "192.168.0.50",
      port: 9100,
      mac: "de:ad:be:ef:00:01",
    });
  });

  it("strips Electron's wrapping from the shell's message", async () => {
    installBridge(async () => {
      throw new Error(
        "Error invoking remote method 'arca-desktop:print-tcp': Error: La impresora 192.168.0.50:9100 no responde.",
      );
    });
    await expect(printLan(bytes, lan)).rejects.toThrow(/^La impresora 192.168.0.50:9100 no responde\.$/);
  });
});
