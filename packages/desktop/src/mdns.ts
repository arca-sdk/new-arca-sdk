/**
 * Just enough multicast DNS (RFC 6762) and DNS-SD (RFC 6763) to ask the
 * network "who prints here?" and read the answers. Epson, Star and Bixolon
 * network printers announce themselves this way, with a name that tells two
 * of the same model apart; no-brand ones mostly keep quiet, which is why
 * this is a hint next to the address and MAC, never the way to find the
 * printer.
 */
import dgram from "node:dgram";
import os from "node:os";

const MDNS_ADDRESS = "224.0.0.251";
const MDNS_PORT = 5353;
const TYPE_A = 1;
const TYPE_PTR = 12;
const TYPE_SRV = 33;
const CLASS_IN = 1;
/** "Answer me directly": the reply comes to this socket, not the group. */
const QU_BIT = 0x8000;

/** Raw TCP printing (port 9100) and the LPD service most printers also list. */
export const PRINTER_SERVICES = ["_pdl-datastream._tcp.local", "_printer._tcp.local"];

export type DnsRecord =
  | { type: "PTR"; name: string[]; target: string[] }
  | { type: "SRV"; name: string[]; target: string[]; port: number }
  | { type: "A"; name: string[]; address: string };

function labelsOf(name: string): string[] {
  return name.split(".").filter((label) => label !== "");
}

function key(labels: readonly string[]): string {
  return labels.map((label) => label.toLowerCase()).join(".");
}

/** A query for the PTR records of `services`, one question each. */
export function buildPtrQuery(services: readonly string[]): Buffer {
  const parts: Buffer[] = [];
  const header = Buffer.alloc(12);
  header.writeUInt16BE(services.length, 4);
  parts.push(header);
  for (const service of services) {
    for (const label of labelsOf(service)) {
      const bytes = Buffer.from(label, "utf8");
      parts.push(Buffer.from([bytes.length]), bytes);
    }
    const tail = Buffer.alloc(5);
    tail.writeUInt16BE(TYPE_PTR, 1);
    tail.writeUInt16BE(CLASS_IN | QU_BIT, 3);
    parts.push(tail);
  }
  return Buffer.concat(parts);
}

/** A domain name at `offset`, following compression pointers. */
function readName(buffer: Buffer, offset: number): { labels: string[]; next: number } {
  const labels: string[] = [];
  let position = offset;
  let next = -1;
  let hops = 0;
  for (;;) {
    if (position >= buffer.length) throw new Error("name runs past the message");
    const length = buffer[position] ?? 0;
    if (length === 0) {
      position += 1;
      break;
    }
    if ((length & 0xc0) === 0xc0) {
      if (position + 1 >= buffer.length) throw new Error("pointer runs past the message");
      if (next === -1) next = position + 2;
      position = ((length & 0x3f) << 8) | (buffer[position + 1] ?? 0);
      if (++hops > 64) throw new Error("pointer loop");
      continue;
    }
    if (position + 1 + length > buffer.length) throw new Error("label runs past the message");
    labels.push(buffer.toString("utf8", position + 1, position + 1 + length));
    position += 1 + length;
  }
  return { labels, next: next === -1 ? position : next };
}

/**
 * The PTR, SRV and A records of a DNS message, from every section. Anything
 * else (TXT, AAAA, NSEC) is skipped; a message that does not parse yields
 * what was read before the damage.
 */
export function parseDnsRecords(message: Buffer): DnsRecord[] {
  const records: DnsRecord[] = [];
  try {
    if (message.length < 12) return records;
    const questions = message.readUInt16BE(4);
    const answers =
      message.readUInt16BE(6) + message.readUInt16BE(8) + message.readUInt16BE(10);
    let offset = 12;
    for (let i = 0; i < questions; i++) {
      offset = readName(message, offset).next + 4;
    }
    for (let i = 0; i < answers; i++) {
      const { labels: name, next } = readName(message, offset);
      const type = message.readUInt16BE(next);
      const length = message.readUInt16BE(next + 8);
      const data = next + 10;
      offset = data + length;
      if (offset > message.length) break;
      if (type === TYPE_PTR) {
        records.push({ type: "PTR", name, target: readName(message, data).labels });
      } else if (type === TYPE_SRV) {
        records.push({
          type: "SRV",
          name,
          port: message.readUInt16BE(data + 4),
          target: readName(message, data + 6).labels,
        });
      } else if (type === TYPE_A && length === 4) {
        records.push({
          type: "A",
          name,
          address: Array.from(message.subarray(data, data + 4)).join("."),
        });
      }
    }
  } catch {
    // A truncated or hostile packet: keep what was read.
  }
  return records;
}

/**
 * Address → what the printer at it calls itself. The instance name of a
 * printing service ("EPSON TM-T20III-A1B2C3"), or failing that the host name
 * it announces ("EPSONA1B2C3"), by following PTR → SRV → A.
 */
export function printerNames(
  records: readonly DnsRecord[],
  services: readonly string[] = PRINTER_SERVICES,
): Map<string, string> {
  const serviceKeys = new Set(services.map((service) => key(labelsOf(service))));
  const instances = new Map<string, string>();
  for (const record of records) {
    if (record.type === "PTR" && serviceKeys.has(key(record.name)) && record.target[0]) {
      instances.set(key(record.target), record.target[0]);
    }
  }
  const hosts = new Map<string, { instance?: string; hostname: string }>();
  for (const record of records) {
    if (record.type !== "SRV" || !record.target[0]) continue;
    const host = key(record.target);
    const instance = instances.get(key(record.name));
    const known = hosts.get(host);
    if (!known || (instance && !known.instance)) {
      hosts.set(host, { instance: instance ?? known?.instance, hostname: record.target[0] });
    }
  }
  const names = new Map<string, string>();
  for (const record of records) {
    if (record.type !== "A") continue;
    const host = hosts.get(key(record.name));
    if (host && !names.has(record.address)) {
      names.set(record.address, host.instance ?? host.hostname);
    }
  }
  return names;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function closeQuietly(socket: dgram.Socket): void {
  try {
    socket.close();
  } catch {
    // Already closed: an error closes it, and so does the end of the search.
  }
}

/**
 * Asks on every interface and listens for `timeoutMs`. Printers answer this
 * socket directly (the query asks them to), and the group is joined as well
 * in case one answers everybody instead; that second part may be refused on
 * a machine where something else owns the port, and then does without.
 */
export async function discoverPrinterNames(timeoutMs: number): Promise<Map<string, string>> {
  const records: DnsRecord[] = [];
  // The sockets still alive; a socket that errors leaves at once, so a later
  // question is never sent on a closed one (which throws).
  const sockets = new Set<dgram.Socket>();
  const query = buildPtrQuery(PRINTER_SERVICES);
  const onMessage = (message: Buffer) => records.push(...parseDnsRecords(message));

  const addresses = Object.values(os.networkInterfaces())
    .flat()
    .filter((entry) => entry?.family === "IPv4" && !entry.internal)
    .map((entry) => entry!.address);

  // A socket that cannot bind, or whose interface goes away mid-search, is
  // closed and left out; the others carry on. Nothing here may throw: an
  // uncaught error in the main process takes the whole window down.
  const open = (bind: (socket: dgram.Socket) => Promise<void>) =>
    new Promise<dgram.Socket | null>((resolve) => {
      const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
      const drop = () => {
        sockets.delete(socket);
        closeQuietly(socket);
        resolve(null);
      };
      socket.on("error", drop);
      socket.on("message", onMessage);
      bind(socket).then(() => resolve(socket), drop);
    });

  for (const address of addresses) {
    const socket = await open(
      (socket) =>
        new Promise((resolve, reject) => {
          socket.once("error", reject);
          socket.bind(0, address, () => {
            try {
              socket.setMulticastInterface(address);
              resolve();
            } catch (error) {
              reject(error);
            }
          });
        }),
    );
    if (socket) sockets.add(socket);
  }
  const listener = await open(
    (socket) =>
      new Promise((resolve, reject) => {
        socket.once("error", reject);
        socket.bind(MDNS_PORT, () => {
          for (const address of addresses) {
            try {
              socket.addMembership(MDNS_ADDRESS, address);
            } catch {
              // Not on this interface, then.
            }
          }
          resolve();
        });
      }),
  );
  if (listener) sockets.add(listener);

  const ask = () => {
    for (const socket of sockets) {
      if (socket === listener) continue;
      try {
        socket.send(query, MDNS_PORT, MDNS_ADDRESS, () => {});
      } catch {
        // Closed between the check and the send: its error handler drops it.
      }
    }
  };
  ask();
  // Multicast is lossy; a second question is how every browser does it.
  const again = setTimeout(ask, Math.min(400, timeoutMs / 2));
  await sleep(timeoutMs);
  clearTimeout(again);
  for (const socket of sockets) closeQuietly(socket);
  return printerNames(records);
}
