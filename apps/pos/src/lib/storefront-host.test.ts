import { describe, expect, it } from "vitest";
import {
  canonicalStoreUrl,
  isPosHost,
  isValidStoreDomain,
  normalizeStoreDomain,
  storefrontRewrite,
} from "./storefront-host.ts";

function input(href: string): string | undefined {
  const result = storefrontRewrite.input!({ url: new URL(href) });
  return result === undefined ? undefined : String(result);
}

function output(href: string): string | undefined {
  const result = storefrontRewrite.output!({ url: new URL(href) });
  return result === undefined ? undefined : String(result);
}

describe("isPosHost", () => {
  it("knows the POS's own hosts", () => {
    expect(isPosHost("pos.sur.uno")).toBe(true);
    expect(isPosHost("POS.sur.uno")).toBe(true);
    expect(isPosHost("new-arca-sdk-pos-git-dev-team.vercel.app")).toBe(true);
    expect(isPosHost("localhost")).toBe(true);
    expect(isPosHost("127.0.0.1")).toBe(true);
  });

  it("knows a developer's machine reached through Tailscale", () => {
    expect(isPosHost("laptop.tail1234.ts.net")).toBe(true);
    expect(isValidStoreDomain("laptop.tail1234.ts.net")).toBe(false);
  });

  it("treats anything else as a store's domain", () => {
    expect(isPosHost("mitienda.com")).toBe(false);
    expect(isPosHost("tienda.localhost")).toBe(false);
    expect(isPosHost("sur.uno")).toBe(false);
  });
});

describe("normalizeStoreDomain", () => {
  it("keeps only the bare hostname", () => {
    expect(normalizeStoreDomain(" https://www.MiTienda.com/productos?x=1 ")).toBe(
      "mitienda.com",
    );
    expect(normalizeStoreDomain("tienda.mitienda.com.ar.")).toBe("tienda.mitienda.com.ar");
  });
});

describe("isValidStoreDomain", () => {
  it("takes a hostname that is not the POS's", () => {
    expect(isValidStoreDomain("mitienda.com")).toBe(true);
    expect(isValidStoreDomain("tienda.mitienda.com.ar")).toBe(true);
    expect(isValidStoreDomain("tienda.localhost")).toBe(true);
  });

  it("refuses the POS's hosts, ports and non-hostnames", () => {
    expect(isValidStoreDomain("pos.sur.uno")).toBe(false);
    expect(isValidStoreDomain("algo.vercel.app")).toBe(false);
    expect(isValidStoreDomain("mitienda")).toBe(false);
    expect(isValidStoreDomain("mitienda.com:8080")).toBe(false);
    expect(isValidStoreDomain("mi_tienda.com")).toBe(false);
    expect(isValidStoreDomain("-mitienda.com")).toBe(false);
  });
});

describe("storefrontRewrite", () => {
  it("leaves the POS's hosts alone", () => {
    expect(input("https://pos.sur.uno/catalog")).toBeUndefined();
    expect(input("https://pos.sur.uno/store/demo/cart")).toBeUndefined();
    expect(output("https://pos.sur.uno/store/demo/cart")).toBeUndefined();
  });

  it("reads a store domain's paths as that store's", () => {
    expect(input("https://mitienda.com/")).toBe("https://mitienda.com/store/mitienda.com");
    expect(input("https://www.mitienda.com/product/abc?x=1")).toBe(
      "https://www.mitienda.com/store/mitienda.com/product/abc?x=1",
    );
    expect(input("https://mitienda.com/catalog")).toBe(
      "https://mitienda.com/store/mitienda.com/catalog",
    );
  });

  it("keeps the API and explicit store paths on a store domain", () => {
    expect(input("https://mitienda.com/api/mercadopago/webhook?store=1")).toBeUndefined();
    expect(input("https://mitienda.com/version")).toBeUndefined();
    expect(input("https://mitienda.com/store/demo/order/1?token=t")).toBeUndefined();
  });

  it("writes links without the store prefix, whichever address they carry", () => {
    expect(output("https://mitienda.com/store/mitienda.com")).toBe("https://mitienda.com/");
    expect(output("https://mitienda.com/store/demo/product/abc")).toBe(
      "https://mitienda.com/product/abc",
    );
    expect(output("https://mitienda.com/store/demo/order/1?token=t")).toBe(
      "https://mitienda.com/order/1?token=t",
    );
    expect(output("https://mitienda.com/other")).toBeUndefined();
  });
});

describe("canonicalStoreUrl", () => {
  it("is the same page at the root of the store's domain", () => {
    expect(canonicalStoreUrl("mitienda.com", "/store/demo")).toBe("https://mitienda.com/");
    expect(canonicalStoreUrl("mitienda.com", "/store/demo/")).toBe("https://mitienda.com/");
    expect(canonicalStoreUrl("mitienda.com", "/store/mitienda.com/product/abc")).toBe(
      "https://mitienda.com/product/abc",
    );
  });
});
