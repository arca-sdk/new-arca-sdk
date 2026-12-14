import { describe, expect, it } from "vitest";
import { hostsOf, isInSubnet, subnetOf } from "./lan.ts";

describe("subnetOf", () => {
  it("takes the network of a home router as is", () => {
    expect(subnetOf("192.168.0.10", "255.255.255.0")).toEqual({
      network: "192.168.0.0",
      prefix: 24,
    });
  });

  it("clips a wide network to the /24 around the machine", () => {
    expect(subnetOf("10.1.7.20", "255.255.0.0")).toEqual({
      network: "10.1.7.0",
      prefix: 24,
    });
  });

  it("keeps a small network small", () => {
    expect(subnetOf("192.168.5.13", "255.255.255.240")).toEqual({
      network: "192.168.5.0",
      prefix: 28,
    });
  });

  it("has nowhere to look on a point-to-point link", () => {
    expect(subnetOf("192.168.9.2", "255.255.255.252")).toEqual({
      network: "192.168.9.0",
      prefix: 30,
    });
    expect(subnetOf("192.168.9.2", "255.255.255.254")).toBeNull();
    expect(subnetOf("192.168.9.2", "255.255.255.255")).toBeNull();
  });
});

describe("hostsOf", () => {
  it("leaves out the network and broadcast addresses", () => {
    const hosts = hostsOf({ network: "192.168.0.0", prefix: 24 });
    expect(hosts).toHaveLength(254);
    expect(hosts[0]).toBe("192.168.0.1");
    expect(hosts.at(-1)).toBe("192.168.0.254");
    expect(hostsOf({ network: "10.0.0.16", prefix: 28 })).toEqual([
      "10.0.0.17", "10.0.0.18", "10.0.0.19", "10.0.0.20", "10.0.0.21", "10.0.0.22", "10.0.0.23",
      "10.0.0.24", "10.0.0.25", "10.0.0.26", "10.0.0.27", "10.0.0.28", "10.0.0.29", "10.0.0.30",
    ]);
  });
});

describe("isInSubnet", () => {
  it("tells the printer's network from the neighbour's", () => {
    const subnet = { network: "192.168.1.0", prefix: 24 };
    expect(isInSubnet("192.168.1.254", subnet)).toBe(true);
    expect(isInSubnet("192.168.2.1", subnet)).toBe(false);
    expect(isInSubnet("192.168.0.255", subnet)).toBe(false);
  });
});
