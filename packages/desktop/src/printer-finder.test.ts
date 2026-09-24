import { describe, expect, it, vi } from "vitest";
import { findHostByMac, type NeighbourNetwork } from "./printer-finder.ts";

const mac = "00:11:62:aa:bb:cc";
const other = "de:ad:be:ef:00:01";

/**
 * A network of `devices` (address → MAC), with a neighbour table that may
 * start out `stale` (address → MAC as last heard) and that a probe brings up
 * to date for the address probed, as connecting does on a real machine.
 */
function fakeNeighbours(
  devices: Record<string, string>,
  stale: Record<string, string> = {},
  isNeighbour: (host: string) => boolean = () => true,
): NeighbourNetwork & { probed: string[] } {
  const table = new Map(Object.entries(stale));
  const probed: string[] = [];
  const probe = (host: string) => {
    probed.push(host);
    const known = devices[host];
    if (known) table.set(host, known);
    else table.delete(host);
    return host in devices;
  };
  return {
    probed,
    readArpTable: vi.fn(async () => new Map(table)),
    isNeighbour,
    isPortOpen: vi.fn(async (host) => probe(host)),
    sweep: vi.fn(async () => Object.keys(devices).filter(probe)),
  };
}

describe("findHostByMac", () => {
  it("takes the table's word once the address answers and still carries the MAC", async () => {
    const network = fakeNeighbours({ "192.168.0.50": mac }, { "192.168.0.50": mac });
    expect(await findHostByMac(mac, 9100, network)).toBe("192.168.0.50");
    expect(network.sweep).not.toHaveBeenCalled();
  });

  it("sees through a stale entry whose address went to another device", async () => {
    const network = fakeNeighbours(
      { "192.168.0.50": other, "192.168.0.73": mac },
      { "192.168.0.50": mac },
    );
    expect(await findHostByMac(mac, 9100, network)).toBe("192.168.0.73");
    expect(network.sweep).toHaveBeenCalled();
  });

  it("does not settle for an entry nobody answers at", async () => {
    const network = fakeNeighbours({ "192.168.0.50": other }, { "192.168.0.73": mac });
    expect(await findHostByMac(mac, 9100, network)).toBeUndefined();
  });

  it("finds the printer the sweep just heard from", async () => {
    const network = fakeNeighbours({ "192.168.0.1": other, "192.168.0.73": mac });
    expect(await findHostByMac(mac, 9100, network)).toBe("192.168.0.73");
    expect(network.probed).toContain("192.168.0.73");
  });

  it("never mistakes a router for a printer behind it", async () => {
    const network = fakeNeighbours(
      { "192.168.0.1": mac },
      { "192.168.0.1": mac },
      (host) => host !== "192.168.0.1",
    );
    expect(await findHostByMac(mac, 9100, network)).toBeUndefined();
  });
});
