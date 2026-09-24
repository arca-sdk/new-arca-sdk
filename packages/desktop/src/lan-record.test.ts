import { describe, expect, it } from "vitest";
import {
  afterLanPrint,
  isApprovedLanPrinter,
  lanPrinterTarget,
  type LanPrinterRecord,
} from "./lan-record.ts";

const approved: LanPrinterRecord = { host: "192.168.0.50", port: 9100 };
const mac = "00:11:62:aa:bb:cc";

describe("isApprovedLanPrinter", () => {
  it("is the address the operator said yes to, on that port", () => {
    expect(isApprovedLanPrinter(approved, "192.168.0.50", 9100)).toBe(true);
    expect(isApprovedLanPrinter(approved, "192.168.0.51", 9100)).toBe(false);
    expect(isApprovedLanPrinter(approved, "192.168.0.50", 9101)).toBe(false);
    expect(isApprovedLanPrinter(null, "192.168.0.50", 9100)).toBe(false);
  });

  it("is also where the shell found the same printer since", () => {
    const moved = { ...approved, mac, currentHost: "192.168.0.73" };
    expect(isApprovedLanPrinter(moved, "192.168.0.73", 9100)).toBe(true);
    expect(isApprovedLanPrinter(moved, "192.168.0.50", 9100)).toBe(true);
  });
});

describe("lanPrinterTarget", () => {
  it("redirects a job for the old address to where the printer is", () => {
    const moved = { ...approved, mac, currentHost: "192.168.0.73" };
    expect(lanPrinterTarget(moved, "192.168.0.50")).toBe("192.168.0.73");
    expect(lanPrinterTarget(moved, "192.168.0.73")).toBe("192.168.0.73");
    expect(lanPrinterTarget(approved, "192.168.0.50")).toBe("192.168.0.50");
  });
});

describe("afterLanPrint", () => {
  it("learns the MAC on the first print and keeps it", () => {
    const learned = afterLanPrint(approved, { host: "192.168.0.50", usedHost: "192.168.0.50", mac });
    expect(learned).toEqual({ ...approved, mac });
    expect(
      afterLanPrint(learned, { host: "192.168.0.50", usedHost: "192.168.0.50", mac: "de:ad:be:ef:00:01" }),
    ).toEqual(learned);
    expect(afterLanPrint(learned, { host: "192.168.0.50", usedHost: "192.168.0.50" })).toEqual(learned);
  });

  it("notes where the printer moved while the page still uses the old address", () => {
    const learned = { ...approved, mac };
    expect(afterLanPrint(learned, { host: "192.168.0.50", usedHost: "192.168.0.73", mac })).toEqual({
      ...learned,
      currentHost: "192.168.0.73",
    });
  });

  it("makes the new address the one of record once the page uses it", () => {
    const moved = { ...approved, mac, currentHost: "192.168.0.73" };
    expect(afterLanPrint(moved, { host: "192.168.0.73", usedHost: "192.168.0.73", mac })).toEqual({
      host: "192.168.0.73",
      port: 9100,
      mac,
    });
  });

  it("forgets the detour when the printer is back at the address of record", () => {
    const moved = { ...approved, mac, currentHost: "192.168.0.73" };
    expect(afterLanPrint(moved, { host: "192.168.0.50", usedHost: "192.168.0.50", mac })).toEqual({
      ...approved,
      mac,
    });
  });
});
