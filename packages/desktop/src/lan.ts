/**
 * The IPv4 networks this machine is plugged into, and a way to knock on
 * every door of them. A ticket printer is on one of these, at whatever
 * address the router felt like giving it today.
 */
import net from "node:net";
import os from "node:os";
import { isPrivateIpv4 } from "./bridge.ts";

export interface Subnet {
  /** The first address of the network, e.g. `192.168.0.0`. */
  network: string;
  /** 24 to 30: never wider, see `localSubnets`. */
  prefix: number;
}

/** The widest network worth sweeping: 254 addresses, a couple of seconds. */
const MAX_HOSTS_PREFIX = 24;

export function ipv4ToNumber(ip: string): number {
  return ip.split(".").reduce((n, octet) => n * 256 + Number(octet), 0);
}

export function numberToIpv4(n: number): string {
  return [24, 16, 8, 0].map((shift) => (n >>> shift) & 255).join(".");
}

function prefixOfMask(mask: string): number {
  const bits = ipv4ToNumber(mask).toString(2);
  return bits.indexOf("0") === -1 ? 32 : bits.indexOf("0");
}

/**
 * The network around `address`, clipped to a /24. A /16 at a shop is a
 * router's default, not sixty thousand devices, and the printer sits next
 * to the register: the /24 around the machine's own address is where to
 * look. Anything narrower than a /30 has no room for a printer.
 */
export function subnetOf(address: string, netmask: string): Subnet | null {
  const prefix = Math.max(prefixOfMask(netmask), MAX_HOSTS_PREFIX);
  if (prefix > 30) return null;
  const size = 2 ** (32 - prefix);
  const network = Math.floor(ipv4ToNumber(address) / size) * size;
  return { network: numberToIpv4(network), prefix };
}

/** The private IPv4 networks of every interface that is up, without repeats. */
export function localSubnets(): Subnet[] {
  const seen = new Set<string>();
  const subnets: Subnet[] = [];
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const entry of addresses ?? []) {
      if (entry.family !== "IPv4" || entry.internal || !isPrivateIpv4(entry.address)) {
        continue;
      }
      const subnet = subnetOf(entry.address, entry.netmask);
      if (!subnet) continue;
      const key = `${subnet.network}/${subnet.prefix}`;
      if (seen.has(key)) continue;
      seen.add(key);
      subnets.push(subnet);
    }
  }
  return subnets;
}

/** This machine's own addresses: no point knocking on them. */
export function localAddresses(): Set<string> {
  const own = new Set<string>();
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const entry of addresses ?? []) {
      if (entry.family === "IPv4") own.add(entry.address);
    }
  }
  return own;
}

export function isInSubnet(ip: string, subnet: Subnet): boolean {
  const size = 2 ** (32 - subnet.prefix);
  const start = ipv4ToNumber(subnet.network);
  const n = ipv4ToNumber(ip);
  return n >= start && n < start + size;
}

/** The addresses a device could have on `subnet` (no network, no broadcast). */
export function hostsOf(subnet: Subnet): string[] {
  const size = 2 ** (32 - subnet.prefix);
  const start = ipv4ToNumber(subnet.network);
  const hosts: string[] = [];
  for (let n = start + 1; n < start + size - 1; n++) hosts.push(numberToIpv4(n));
  return hosts;
}

/** Whether something accepts a TCP connection at `host:port` within `timeoutMs`. */
export function isPortOpen(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** Probes many addresses, `concurrency` at a time, in the order given. */
export async function openPorts(
  hosts: readonly string[],
  port: number,
  options: { timeoutMs: number; concurrency: number },
): Promise<string[]> {
  const open: string[] = [];
  let next = 0;
  async function worker() {
    while (next < hosts.length) {
      const host = hosts[next++];
      if (host !== undefined && (await isPortOpen(host, port, options.timeoutMs))) {
        open.push(host);
      }
    }
  }
  await Promise.all(Array.from({ length: options.concurrency }, worker));
  return open.sort((a, b) => ipv4ToNumber(a) - ipv4ToNumber(b));
}
