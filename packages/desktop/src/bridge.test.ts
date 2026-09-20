import { describe, expect, it } from "vitest";
import { isPrivateIpv4, MAX_PRINT_BYTES, tcpPrintJobError } from "./bridge.ts";

describe("isPrivateIpv4", () => {
  it("accepts the private and link-local ranges", () => {
    for (const host of ["10.0.0.5", "172.16.0.1", "172.31.255.254", "192.168.0.50", "169.254.10.10"]) {
      expect(isPrivateIpv4(host), host).toBe(true);
    }
  });

  it("refuses everything that leaves the shop", () => {
    for (const host of [
      "8.8.8.8",
      "172.15.0.1",
      "172.32.0.1",
      "192.169.0.1",
      "127.0.0.1",
      "0.0.0.0",
      "192.168.0.256",
      "192.168.0",
      "printer.local",
      "evil.example",
      "::1",
      "192.168.0.50.evil.example",
      "",
    ]) {
      expect(isPrivateIpv4(host), host).toBe(false);
    }
  });
});

describe("tcpPrintJobError", () => {
  const job = { host: "192.168.0.50", port: 9100, byteLength: 2048 };

  it("lets a receipt for a LAN printer through", () => {
    expect(tcpPrintJobError(job)).toBeNull();
  });

  it("names what is wrong", () => {
    expect(tcpPrintJobError({ ...job, host: "8.8.8.8" })).toMatch(/red local/);
    expect(tcpPrintJobError({ ...job, port: 70000 })).toMatch(/puerto/);
    expect(tcpPrintJobError({ ...job, port: "9100" })).toMatch(/puerto/);
    expect(tcpPrintJobError({ ...job, byteLength: 0 })).toMatch(/nada/);
    expect(tcpPrintJobError({ ...job, byteLength: MAX_PRINT_BYTES + 1 })).toMatch(
      /grande/,
    );
    expect(tcpPrintJobError({ ...job, byteLength: undefined })).toMatch(/nada/);
  });
});
