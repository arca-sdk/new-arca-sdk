import { describe, expect, it } from "vitest";
import { buildPtrQuery, parseDnsRecords, printerNames } from "./mdns.ts";

/** Labels as they go on the wire, without the terminator. */
function labels(...names: string[]): number[] {
  const bytes: number[] = [];
  for (const label of names) {
    const encoded = Array.from(Buffer.from(label, "utf8"));
    bytes.push(encoded.length, ...encoded);
  }
  return bytes;
}

/** A whole name, uncompressed. */
function name(...names: string[]): number[] {
  return [...labels(...names), 0];
}

function u16(value: number): number[] {
  return [(value >> 8) & 0xff, value & 0xff];
}

function record(owner: number[], type: number, rdata: number[]): number[] {
  return [...owner, ...u16(type), ...u16(1), 0, 0, 0, 120, ...u16(rdata.length), ...rdata];
}

describe("buildPtrQuery", () => {
  it("asks for each service, wanting a direct answer", () => {
    const query = buildPtrQuery(["_pdl-datastream._tcp.local"]);
    expect(Array.from(query.subarray(0, 12))).toEqual([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    expect(Array.from(query.subarray(12))).toEqual([
      ...name("_pdl-datastream", "_tcp", "local"),
      ...u16(12),
      ...u16(0x8001),
    ]);
  });
});

describe("parseDnsRecords and printerNames", () => {
  const service = name("_pdl-datastream", "_tcp", "local");
  // The service type at offset 12 (right after the header): a pointer to
  // it is what a real responder writes instead of repeating it.
  const pointerToService = [0xc0, 12];
  const instance = [...labels("EPSON TM-T20III-A1B2C3"), ...pointerToService];
  const hostname = name("EPSONA1B2C3", "local");

  const response = Buffer.from([
    ...u16(0), ...u16(0x8400), ...u16(0), ...u16(1), ...u16(0), ...u16(3),
    // Answer: PTR service → instance.
    ...record(service, 12, instance),
    // Additional: SRV instance → host:9100, A host → address, plus a TXT.
    ...record(instance, 33, [...u16(0), ...u16(0), ...u16(9100), ...hostname]),
    ...record(hostname, 1, [192, 168, 0, 73]),
    ...record(hostname, 16, [7, ...Buffer.from("txtvers")]),
  ]);

  it("follows PTR to SRV to A, compression pointers included", () => {
    const records = parseDnsRecords(response);
    expect(records).toEqual([
      {
        type: "PTR",
        name: ["_pdl-datastream", "_tcp", "local"],
        target: ["EPSON TM-T20III-A1B2C3", "_pdl-datastream", "_tcp", "local"],
      },
      {
        type: "SRV",
        name: ["EPSON TM-T20III-A1B2C3", "_pdl-datastream", "_tcp", "local"],
        port: 9100,
        target: ["EPSONA1B2C3", "local"],
      },
      { type: "A", name: ["EPSONA1B2C3", "local"], address: "192.168.0.73" },
    ]);
    expect(printerNames(records)).toEqual(new Map([["192.168.0.73", "EPSON TM-T20III-A1B2C3"]]));
  });

  it("falls back to the host name when only that is known", () => {
    const names = printerNames([
      { type: "SRV", name: ["Star TSP143", "_printer", "_tcp", "local"], port: 515, target: ["TSP143-9F8E7D", "local"] },
      { type: "A", name: ["tsp143-9f8e7d", "local"], address: "192.168.0.80" },
    ]);
    expect(names).toEqual(new Map([["192.168.0.80", "TSP143-9F8E7D"]]));
  });

  it("names nothing for a service it did not ask about", () => {
    const names = printerNames([
      { type: "PTR", name: ["_http", "_tcp", "local"], target: ["Router", "_http", "_tcp", "local"] },
      { type: "SRV", name: ["Router", "_http", "_tcp", "local"], port: 80, target: ["router", "local"] },
      { type: "A", name: ["router", "local"], address: "192.168.0.1" },
    ]);
    // The SRV still names the host; without a printing PTR it is only a hostname.
    expect(names).toEqual(new Map([["192.168.0.1", "router"]]));
  });

  it("survives a truncated message", () => {
    expect(parseDnsRecords(response.subarray(0, 40))).toEqual([]);
    expect(parseDnsRecords(Buffer.from([0xc0, 0x00]))).toEqual([]);
    const loop = Buffer.from([...u16(0), ...u16(0), ...u16(0), ...u16(1), ...u16(0), ...u16(0), 0xc0, 12, ...u16(12), ...u16(1), 0, 0, 0, 0, ...u16(2), 0xc0, 12]);
    expect(parseDnsRecords(loop)).toEqual([]);
  });
});
