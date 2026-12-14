import { describe, expect, it } from "vitest";
import { parseArpTable } from "./arp.ts";

describe("parseArpTable", () => {
  it("reads /proc/net/arp on Linux, skipping incomplete entries", () => {
    const text = [
      "IP address       HW type     Flags       HW address            Mask     Device",
      "192.168.0.1      0x1         0x2         a4:2b:8c:11:22:33     *        eth0",
      "192.168.0.50     0x1         0x2         00:11:62:AA:BB:CC     *        eth0",
      "192.168.0.77     0x1         0x0         00:00:00:00:00:00     *        eth0",
      "",
    ].join("\n");
    expect(parseArpTable(text)).toEqual(
      new Map([
        ["192.168.0.1", "a4:2b:8c:11:22:33"],
        ["192.168.0.50", "00:11:62:aa:bb:cc"],
      ]),
    );
  });

  it("reads arp -a on Windows, blocks and dashes included", () => {
    const text = [
      "",
      "Interface: 192.168.0.10 --- 0x5",
      "  Internet Address      Physical Address      Type",
      "  192.168.0.1           a4-2b-8c-11-22-33     dynamic",
      "  192.168.0.50          00-11-62-aa-bb-cc     dynamic",
      "  192.168.0.255         ff-ff-ff-ff-ff-ff     static",
      "  224.0.0.251           01-00-5e-00-00-fb     static",
      "",
      "Interface: 10.0.0.2 --- 0x9",
      "  Internet Address      Physical Address      Type",
      "  10.0.0.1              b8-27-eb-00-00-01     dynamic",
    ].join("\r\n");
    expect(parseArpTable(text)).toEqual(
      new Map([
        ["192.168.0.1", "a4:2b:8c:11:22:33"],
        ["192.168.0.50", "00:11:62:aa:bb:cc"],
        ["224.0.0.251", "01:00:5e:00:00:fb"],
        ["10.0.0.1", "b8:27:eb:00:00:01"],
      ]),
    );
  });

  it("reads arp -an on macOS, padding the octets", () => {
    const text = [
      "? (192.168.0.1) at a4:2b:8c:11:22:33 on en0 ifscope [ethernet]",
      "? (192.168.0.50) at 0:11:62:aa:bb:c on en0 ifscope [ethernet]",
      "? (192.168.0.60) at (incomplete) on en0 ifscope [ethernet]",
    ].join("\n");
    expect(parseArpTable(text)).toEqual(
      new Map([
        ["192.168.0.1", "a4:2b:8c:11:22:33"],
        ["192.168.0.50", "00:11:62:aa:bb:0c"],
      ]),
    );
  });
});
