/**
 * The neighbour (ARP) table: which hardware address answers for each IPv4
 * address the machine talked to lately. It is how the shell learns a
 * printer's MAC after printing to it, and how it finds the printer again
 * once the router has moved it (see `printer-finder.ts`).
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { normalizeMac } from "./bridge.ts";

const IPV4 = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/;
/** Windows writes `a4-2b-8c-11-22-33`, macOS `0:11:22:33:44:55`. */
const MAC = /\b([0-9a-f]{1,2}(?:[:-][0-9a-f]{1,2}){5})\b/i;

/**
 * IPv4 address → MAC, from what any of the three systems prints:
 *
 * - Linux `/proc/net/arp` (and `ip neigh`): one entry per line, incomplete
 *   ones as all zeros (or without a `lladdr`).
 * - Windows `arp -a`: one `Interface:` block per adapter, entries in
 *   columns, the header line has no MAC.
 * - macOS `arp -an`: `? (192.168.0.50) at 0:11:22:33:44:55 on en0`, or
 *   `(incomplete)`.
 *
 * Anything without both an address and a hardware address (headers,
 * incomplete entries, the broadcast entry) is skipped.
 */
export function parseArpTable(text: string): Map<string, string> {
  const table = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const ip = IPV4.exec(line)?.[1];
    const rawMac = MAC.exec(line)?.[1];
    if (!ip || !rawMac) continue;
    const mac = normalizeMac(rawMac);
    if (mac) table.set(ip, mac);
  }
  return table;
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { timeout: 5_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

/** The table as the system has it now; empty when it cannot be read. */
export async function readArpTable(): Promise<Map<string, string>> {
  try {
    if (process.platform === "linux") {
      return parseArpTable(await fs.readFile("/proc/net/arp", "utf8"));
    }
    return parseArpTable(
      await run("arp", process.platform === "win32" ? ["-a"] : ["-an"]),
    );
  } catch {
    return new Map();
  }
}
