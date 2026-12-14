import net from "node:net";
import { describe, expect, it, vi } from "vitest";
import type { LanPrinterRecord } from "./lan-record.ts";
import {
  oneSearchAtATime,
  PrinterMovedError,
  PrinterUnreachableError,
  printToLanPrinter,
  sendIdentification,
  sendToTcpPrinter,
  type LanPrinterNetwork,
} from "./tcp-print.ts";

const data = Uint8Array.from([1, 2, 3]);
const mac = "00:11:62:aa:bb:cc";

/**
 * A network where `devices` (address → MAC) answer and the rest is silent.
 * Connecting refreshes the neighbour table, so `macOf` answers from
 * `devices`; the search goes by `arp` when given, which is how a stale
 * table (an address that changed hands since) is modelled.
 */
function fakeNetwork(
  devices: Record<string, string>,
  arp: Record<string, string> = devices,
): LanPrinterNetwork & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    send: vi.fn(async (host, _port, _data, beforeSend) => {
      if (!(host in devices)) {
        throw new PrinterUnreachableError(`La impresora ${host} no responde.`);
      }
      await beforeSend?.();
      sent.push(host);
    }),
    macOf: vi.fn(async (host) => devices[host]),
    findHostByMac: vi.fn(
      async (wanted) => Object.entries(arp).find(([, known]) => known === wanted)?.[0],
    ),
  };
}

function job(record: LanPrinterRecord, host = record.host) {
  return { host, port: 9100, data, record };
}

describe("printToLanPrinter", () => {
  it("prints at the approved address and learns the printer's MAC", async () => {
    const network = fakeNetwork({ "192.168.0.50": mac });
    const result = await printToLanPrinter(job({ host: "192.168.0.50", port: 9100 }), network);
    expect(network.sent).toEqual(["192.168.0.50"]);
    expect(result).toEqual({
      usedHost: "192.168.0.50",
      record: { host: "192.168.0.50", port: 9100, mac },
    });
    expect(network.findHostByMac).not.toHaveBeenCalled();
  });

  it("does without a MAC when the neighbour table has none", async () => {
    const network = fakeNetwork({ "192.168.0.50": undefined as unknown as string });
    const result = await printToLanPrinter(job({ host: "192.168.0.50", port: 9100 }), network);
    expect(result.record).toEqual({ host: "192.168.0.50", port: 9100 });
  });

  it("follows the printer when its address stops answering", async () => {
    const network = fakeNetwork({ "192.168.0.73": mac });
    const result = await printToLanPrinter(
      job({ host: "192.168.0.50", port: 9100, mac }),
      network,
    );
    expect(network.sent).toEqual(["192.168.0.73"]);
    expect(result).toEqual({
      usedHost: "192.168.0.73",
      record: { host: "192.168.0.50", port: 9100, mac, currentHost: "192.168.0.73" },
    });
  });

  it("does not print on whatever took the printer's old address", async () => {
    const other = "de:ad:be:ef:00:01";
    const network = fakeNetwork({ "192.168.0.50": other, "192.168.0.73": mac });
    const result = await printToLanPrinter(
      job({ host: "192.168.0.50", port: 9100, mac }),
      network,
    );
    expect(network.sent).toEqual(["192.168.0.73"]);
    expect(result.usedHost).toBe("192.168.0.73");
  });

  it("sends a job for the old address straight to where the printer moved", async () => {
    const network = fakeNetwork({ "192.168.0.73": mac });
    const record = { host: "192.168.0.50", port: 9100, mac, currentHost: "192.168.0.73" };
    const result = await printToLanPrinter(job(record), network);
    expect(network.sent).toEqual(["192.168.0.73"]);
    expect(network.findHostByMac).not.toHaveBeenCalled();
    expect(result.record).toEqual(record);
  });

  it("makes the new address the one of record once the page uses it", async () => {
    const network = fakeNetwork({ "192.168.0.73": mac });
    const record = { host: "192.168.0.50", port: 9100, mac, currentHost: "192.168.0.73" };
    const result = await printToLanPrinter(job(record, "192.168.0.73"), network);
    expect(result.record).toEqual({ host: "192.168.0.73", port: 9100, mac });
  });

  it("says so when the printer is nowhere on the network", async () => {
    const network = fakeNetwork({});
    await expect(
      printToLanPrinter(job({ host: "192.168.0.50", port: 9100, mac }), network),
    ).rejects.toThrow(/no responde.*Tampoco se la encontró/);
    expect(network.sent).toEqual([]);
  });

  it("cannot look for a printer whose MAC it never learned", async () => {
    const network = fakeNetwork({ "192.168.0.73": mac });
    await expect(
      printToLanPrinter(job({ host: "192.168.0.50", port: 9100 }), network),
    ).rejects.toThrow(PrinterUnreachableError);
    expect(network.findHostByMac).not.toHaveBeenCalled();
  });

  it("does not go looking after a failure that is not about the address", async () => {
    const network = fakeNetwork({ "192.168.0.50": mac });
    network.send = vi.fn(async () => {
      throw new Error("La impresora 192.168.0.50:9100 cortó la conexión mientras se imprimía.");
    });
    await expect(
      printToLanPrinter(job({ host: "192.168.0.50", port: 9100, mac }), network),
    ).rejects.toThrow(/cortó/);
    expect(network.findHostByMac).not.toHaveBeenCalled();
  });

  it("checks the MAC again before writing where the search sent it", async () => {
    // The search went by a table entry that was stale: by the time of the
    // write, the address it found holds another device.
    const network = fakeNetwork(
      { "192.168.0.73": "de:ad:be:ef:00:01" },
      { "192.168.0.73": mac },
    );
    await expect(
      printToLanPrinter(job({ host: "192.168.0.50", port: 9100, mac }), network),
    ).rejects.toThrow(PrinterMovedError);
    expect(network.sent).toEqual([]);
  });

  it("refuses the first print when the address no longer holds the printer picked", async () => {
    const network = fakeNetwork({ "192.168.0.50": "de:ad:be:ef:00:01", "192.168.0.73": mac });
    await expect(
      printToLanPrinter(
        { ...job({ host: "192.168.0.50", port: 9100 }), expectedMac: mac },
        network,
      ),
    ).rejects.toThrow(/otro equipo.*impresora elegida.*Buscala de nuevo/);
    expect(network.sent).toEqual([]);
    // Not the shell's own knowledge: it does not go looking for it.
    expect(network.findHostByMac).not.toHaveBeenCalled();
  });

  it("pins the identity to the printer picked when the address still holds it", async () => {
    const network = fakeNetwork({ "192.168.0.50": mac });
    const result = await printToLanPrinter(
      { ...job({ host: "192.168.0.50", port: 9100 }), expectedMac: mac },
      network,
    );
    expect(network.sent).toEqual(["192.168.0.50"]);
    expect(result.record).toEqual({ host: "192.168.0.50", port: 9100, mac });
  });

  it("does not take the page's word for the MAC when the table has none", async () => {
    const network = fakeNetwork({ "192.168.0.50": undefined as unknown as string });
    const result = await printToLanPrinter(
      { ...job({ host: "192.168.0.50", port: 9100 }), expectedMac: mac },
      network,
    );
    expect(network.sent).toEqual(["192.168.0.50"]);
    expect(result.record).toEqual({ host: "192.168.0.50", port: 9100 });
  });

  it("ignores the page's MAC once it knows the printer's own", async () => {
    const network = fakeNetwork({ "192.168.0.50": mac });
    const result = await printToLanPrinter(
      { ...job({ host: "192.168.0.50", port: 9100, mac }), expectedMac: "de:ad:be:ef:00:01" },
      network,
    );
    expect(network.sent).toEqual(["192.168.0.50"]);
    expect(result.record.mac).toBe(mac);
  });

  it("names the intruder when the address answers with another MAC and nothing else is found", async () => {
    const network = fakeNetwork({ "192.168.0.50": "de:ad:be:ef:00:01" });
    await expect(
      printToLanPrinter(job({ host: "192.168.0.50", port: 9100, mac }), network),
    ).rejects.toThrow(/otro equipo.*Tampoco/);
    expect(network.sent).toEqual([]);
  });
});

describe("PrinterMovedError", () => {
  it("is an Error, so Electron carries its message across", () => {
    expect(new PrinterMovedError("x")).toBeInstanceOf(Error);
  });
});

/** A printer on the loopback that behaves as `onConnection` says. */
async function fakePrinter(onConnection: (socket: net.Socket) => void) {
  const server = net.createServer(onConnection);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

describe("sendToTcpPrinter", () => {
  it("resolves once the printer has taken the whole job", async () => {
    const received: Buffer[] = [];
    const printer = await fakePrinter((socket) => {
      socket.on("data", (chunk) => received.push(chunk));
      socket.on("end", () => socket.end());
    });
    try {
      await sendToTcpPrinter("127.0.0.1", printer.port, Uint8Array.from([1, 2, 3]));
      expect(Buffer.concat(received)).toEqual(Buffer.from([1, 2, 3]));
    } finally {
      await printer.close();
    }
  });

  it("does not pass off a printer that hung up before the job as a success", async () => {
    const printer = await fakePrinter((socket) => socket.end());
    try {
      await expect(
        sendToTcpPrinter("127.0.0.1", printer.port, Uint8Array.from([1]), async () => {
          // The MAC check takes a moment; the printer closes meanwhile.
          await new Promise((resolve) => setTimeout(resolve, 50));
        }),
      ).rejects.toThrow(/cerró la conexión antes de recibir/);
    } finally {
      await printer.close();
    }
  });

  it("writes nothing when the check before sending says no", async () => {
    const received: Buffer[] = [];
    const printer = await fakePrinter((socket) => {
      socket.on("data", (chunk) => received.push(chunk));
    });
    try {
      await expect(
        sendToTcpPrinter("127.0.0.1", printer.port, Uint8Array.from([1]), async () => {
          throw new PrinterMovedError("otro equipo");
        }),
      ).rejects.toThrow(PrinterMovedError);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(received).toEqual([]);
    } finally {
      await printer.close();
    }
  });
});

describe("oneSearchAtATime", () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  }

  it("lets a second press join the search already running for that port", async () => {
    const pending = deferred<string[]>();
    const find = vi.fn(() => pending.promise);
    const search = oneSearchAtATime(find);
    const first = search(9100);
    const second = search(9100);
    expect(find).toHaveBeenCalledTimes(1);
    pending.resolve(["192.168.0.50"]);
    expect(await first).toEqual(["192.168.0.50"]);
    expect(await second).toEqual(["192.168.0.50"]);
    // Done: the next press searches again.
    const again = deferred<string[]>();
    find.mockReturnValueOnce(again.promise);
    const third = search(9100);
    expect(find).toHaveBeenCalledTimes(2);
    again.resolve([]);
    expect(await third).toEqual([]);
  });

  it("answers a search for another port with that port's results, after the current sweep", async () => {
    const first = deferred<string[]>();
    const second = deferred<string[]>();
    const find = vi.fn((port: number) => (port === 9100 ? first.promise : second.promise));
    const search = oneSearchAtATime(find);
    const for9100 = search(9100);
    const for515 = search(515);
    expect(find).toHaveBeenCalledTimes(1);
    first.resolve(["192.168.0.50"]);
    expect(await for9100).toEqual(["192.168.0.50"]);
    await Promise.resolve();
    expect(find).toHaveBeenLastCalledWith(515);
    second.resolve(["192.168.0.80"]);
    expect(await for515).toEqual(["192.168.0.80"]);
  });

  it("runs the next port's search even if the current one failed", async () => {
    const find = vi.fn(async (port: number) => {
      if (port === 9100) throw new Error("boom");
      return [port];
    });
    const search = oneSearchAtATime(find);
    const failing = search(9100);
    const next = search(515);
    await expect(failing).rejects.toThrow("boom");
    expect(await next).toEqual([515]);
  });
});

describe("sendIdentification", () => {
  const candidate = { host: "192.168.0.73", port: 9100, mac, name: "EPSON TM-T20III" };

  it("prints the slip on the printer the search found", async () => {
    const network = fakeNetwork({ "192.168.0.73": mac });
    await sendIdentification(candidate, network);
    expect(network.sent).toEqual(["192.168.0.73"]);
    const bytes = (network.send as ReturnType<typeof vi.fn>).mock.calls[0]?.[2] as Uint8Array;
    expect(Buffer.from(bytes).toString("latin1")).toContain("Soy la impresora");
    expect(Buffer.from(bytes).toString("latin1")).toContain("192.168.0.73");
  });

  it("does not print on whatever took the address since the search", async () => {
    const network = fakeNetwork({ "192.168.0.73": "de:ad:be:ef:00:01" });
    await expect(sendIdentification(candidate, network)).rejects.toThrow(/otro equipo.*Volvé a buscar/);
    expect(network.sent).toEqual([]);
  });

  it("goes unverified for a candidate the search could not put a MAC to", async () => {
    const network = fakeNetwork({ "192.168.0.73": "de:ad:be:ef:00:01" });
    await sendIdentification({ host: "192.168.0.73", port: 9100 }, network);
    expect(network.sent).toEqual(["192.168.0.73"]);
  });
});
