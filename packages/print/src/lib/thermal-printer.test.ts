import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PRINTER_CONFIG } from "./printer-config";
import { printRaw } from "./thermal-printer";

const bytes = new Uint8Array([1]);
const lan = {
  ...DEFAULT_PRINTER_CONFIG,
  transport: "lan" as const,
  lan: { host: "192.168.0.20", port: 9100 },
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("printer resources", () => {
  it("releases the claimed USB interface before closing, even after a failed transfer", async () => {
    const device = {
      configuration: {
        interfaces: [
          {
            interfaceNumber: 3,
            alternate: {
              interfaceClass: 7,
              endpoints: [{ direction: "out", type: "bulk", endpointNumber: 2 }],
            },
          },
        ],
      },
      open: vi.fn(async () => {}),
      claimInterface: vi.fn(async () => {}),
      transferOut: vi.fn(async () => ({ status: "stall" })),
      releaseInterface: vi.fn(async () => {
        throw new Error("already disconnected");
      }),
      close: vi.fn(async () => {}),
    };
    vi.stubGlobal("navigator", { usb: { getDevices: async () => [device] } });
    await expect(printRaw(bytes, DEFAULT_PRINTER_CONFIG)).rejects.toThrow("stall");
    expect(device.transferOut).toHaveBeenCalledWith(2, bytes);
    expect(device.releaseInterface).toHaveBeenCalledWith(3);
    expect(device.releaseInterface).toHaveBeenCalledBefore(device.close);

    device.claimInterface.mockRejectedValueOnce(new Error("busy"));
    await expect(printRaw(bytes, DEFAULT_PRINTER_CONFIG)).rejects.toThrow("tomar control");
    expect(device.releaseInterface).toHaveBeenCalledTimes(1);
    expect(device.close).toHaveBeenCalledTimes(2);
  });

  it("aborts and unlocks the serial writer on failure, then drains the next ticket normally", async () => {
    const cause = new Error("unplugged");
    const writer = {
      write: vi.fn(async () => {}).mockRejectedValueOnce(cause),
      close: vi.fn(async () => {}),
      abort: vi.fn(async () => {}),
      releaseLock: vi.fn(),
    };
    const port = {
      open: vi.fn(async () => {}),
      writable: { getWriter: () => writer },
      close: vi.fn(async () => {}),
    };
    vi.stubGlobal("navigator", { serial: { getPorts: async () => [port] } });
    const config = { ...DEFAULT_PRINTER_CONFIG, transport: "serial" as const };
    await expect(printRaw(bytes, config)).rejects.toMatchObject({ cause, transport: "serial" });
    expect(writer.abort).toHaveBeenCalledBefore(writer.releaseLock);
    expect(writer.releaseLock).toHaveBeenCalledBefore(port.close);
    await printRaw(bytes, config);
    expect(writer.abort).toHaveBeenCalledTimes(1);
    expect(writer.close).toHaveBeenCalledTimes(1);
    expect(writer.releaseLock).toHaveBeenCalledTimes(2);
    expect(port.close).toHaveBeenCalledTimes(2);
  });
});

describe("print queue", () => {
  it("times each wait from its own start without abandoning the original result", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const firstStarted = Deferred.makeUnsafe<void>();
    const secondStarted = Deferred.makeUnsafe<void>();
    const first = Deferred.makeUnsafe<void, Error>();
    const second = Deferred.makeUnsafe<void>();
    const printTcp = vi
      .fn(async (_job: { data: Uint8Array }) => {})
      .mockImplementationOnce(() => {
        Effect.runSync(Deferred.succeed(firstStarted, undefined));
        return Effect.runPromise(Deferred.await(first));
      })
      .mockImplementationOnce(() => {
        Effect.runSync(Deferred.succeed(secondStarted, undefined));
        return Effect.runPromise(Deferred.await(second));
      });
    vi.stubGlobal("arcaDesktop", { printTcp });
    const original = printRaw(bytes, lan);
    const next = printRaw(new Uint8Array([2]), lan);
    const last = printRaw(new Uint8Array([3]), lan);
    await Effect.runPromise(Deferred.await(firstStarted));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(printTcp).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await Effect.runPromise(Deferred.await(secondStarted));
    expect(printTcp).toHaveBeenCalledTimes(2);
    Effect.runSync(Deferred.succeed(second, undefined));
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all([next, last]);
    expect(printTcp.mock.calls.map(([job]) => job.data[0])).toEqual([1, 2, 3]);
    Effect.runSync(Deferred.fail(first, new Error("late failure")));
    await expect(original).rejects.toThrow("late failure");
  });
});
