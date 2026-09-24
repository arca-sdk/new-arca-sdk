/**
 * Finds ticket printers on the shop's network: all of them, for the settings
 * page to choose from, or the one with a given hardware address, for when
 * the router moved it (see `lan-record.ts`).
 */
import dns from "node:dns/promises";
import { readArpTable } from "./arp.ts";
import type { LanPrinterCandidate } from "./bridge.ts";
import {
  hostsOf,
  isInSubnet,
  isPortOpen,
  localAddresses,
  localSubnets,
  openPorts,
} from "./lan.ts";
import { discoverPrinterNames } from "./mdns.ts";

/** A printer answers a connection at once; a silent address is an empty one. */
const PROBE_TIMEOUT_MS = 1_000;
/** 254 addresses in two rounds; Windows copes with this many half-open sockets. */
const PROBE_CONCURRENCY = 128;
const MDNS_TIMEOUT_MS = 1_500;
/** A router that does not answer reverse lookups must not hold up the list. */
const REVERSE_DNS_TIMEOUT_MS = 800;

/**
 * Whether `host` is on a network this machine is directly on. Only then does
 * the neighbour table name the device itself; for anything behind a router
 * it names the router, and that must never be taken for the printer's MAC.
 */
export function isNeighbour(host: string): boolean {
  return localSubnets().some((subnet) => isInSubnet(host, subnet));
}

/** The MAC the neighbour table has for `host`, if it is a neighbour. */
export async function macOf(host: string): Promise<string | undefined> {
  if (!isNeighbour(host)) return undefined;
  return (await readArpTable()).get(host);
}

function hostsWithMac(table: ReadonlyMap<string, string>, mac: string): string[] {
  return [...table].filter(([, known]) => known === mac).map(([host]) => host);
}

/** Every neighbour with `port` open, this machine excluded, lowest address first. */
async function sweep(port: number): Promise<string[]> {
  const own = localAddresses();
  const hosts = localSubnets()
    .flatMap(hostsOf)
    .filter((host) => !own.has(host));
  return openPorts(hosts, port, {
    timeoutMs: PROBE_TIMEOUT_MS,
    concurrency: PROBE_CONCURRENCY,
  });
}

/**
 * Where the printer with `mac` is now, or `undefined` if it is off or gone.
 * The neighbour table may know already (the printer talked to this machine
 * lately); otherwise knocking on every address fills the table, and the
 * address that both answered on `port` and carries the MAC is the one. An
 * entry the sweep did not confirm can be stale, so it only counts when
 * nothing better turned up.
 */
export async function findHostByMac(mac: string, port: number): Promise<string | undefined> {
  for (const host of hostsWithMac(await readArpTable(), mac)) {
    if (isNeighbour(host) && (await isPortOpen(host, port, PROBE_TIMEOUT_MS))) return host;
  }
  const open = new Set(await sweep(port));
  const carrying = hostsWithMac(await readArpTable(), mac).filter(isNeighbour);
  return carrying.find((host) => open.has(host)) ?? carrying[0];
}

async function reverseName(host: string): Promise<string | undefined> {
  const lookup = dns.reverse(host).then((names) => names[0]?.replace(/\.$/, ""));
  const timeout = new Promise<undefined>((resolve) =>
    setTimeout(() => resolve(undefined), REVERSE_DNS_TIMEOUT_MS),
  );
  const name = await Promise.race([lookup, timeout]).catch(() => undefined);
  // "_gateway" and the like are the resolver's own inventions, not a name
  // anybody gave the device.
  return name && !name.startsWith("_") ? name : undefined;
}

/**
 * Every neighbour listening on `port`, with its MAC and the name it goes by
 * (what it announces over mDNS, or failing that what the router calls it).
 */
export async function findLanPrinters(port: number): Promise<LanPrinterCandidate[]> {
  const [open, announced] = await Promise.all([
    sweep(port),
    discoverPrinterNames(MDNS_TIMEOUT_MS),
  ]);
  const table = await readArpTable();
  return Promise.all(
    open.map(async (host) => {
      const candidate: LanPrinterCandidate = { host, port };
      const mac = table.get(host);
      if (mac) candidate.mac = mac;
      const name = announced.get(host) ?? (await reverseName(host));
      if (name) candidate.name = name;
      return candidate;
    }),
  );
}

const ESC = 0x1b;
const GS = 0x1d;

/** Plain ASCII: the code page of a printer this has never talked to is anyone's guess. */
function ascii(text: string): number[] {
  return Array.from(
    text
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^\x20-\x7e]/g, "?"),
    (ch) => ch.charCodeAt(0),
  );
}

/**
 * A slip that says which printer it came out of. Two printers of the same
 * model look the same on the network and on the shelf; this is how the
 * operator learns which address is the one by the register.
 */
export function identificationTicket(candidate: LanPrinterCandidate): Uint8Array {
  const lines: number[] = [];
  const line = (text: string) => lines.push(...ascii(text), 0x0a);
  lines.push(ESC, 0x40, ESC, 0x61, 1, ESC, 0x45, 1);
  line("Soy la impresora");
  lines.push(ESC, 0x45, 0, GS, 0x21, 0x11);
  line(candidate.host);
  lines.push(GS, 0x21, 0x00);
  if (candidate.mac) line(`MAC ${candidate.mac}`);
  if (candidate.name) line(candidate.name);
  line(new Date().toLocaleString("es-AR"));
  lines.push(ESC, 0x64, 3, GS, 0x56, 0x42, 0x00);
  return Uint8Array.from(lines);
}
