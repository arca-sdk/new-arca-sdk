import type { LocationRewrite } from "@tanstack/react-router";

/*
 * A store can be served from its own domain (stores.domain): the same
 * deployment answers pos.sur.uno and, say, mitienda.com, and the host
 * decides which app the request is. On a store's domain the router sees
 * every path under that store (`/product/x` is `/store/mitienda.com/product/x`
 * inside) and the links it renders drop the prefix again.
 */

/**
 * Where the POS itself is served in production. Add a hostname here when
 * the POS gets another one, or it would be treated as a store's domain.
 */
export const POS_HOSTNAMES: readonly string[] = ["pos.sur.uno"];

/**
 * Endings of hostnames that are always the POS and never a store's domain:
 * Vercel's preview and deployment URLs, and Tailscale's, which reach a
 * developer's machine (the dev server allows them, see
 * `@arca-sdk/config/vite`).
 */
const POS_HOST_SUFFIXES: readonly string[] = [".vercel.app", ".ts.net"];

/**
 * Whether a hostname serves the POS (the register, the back office and
 * `/store/<address>`): the production hostnames, Vercel's and Tailscale's
 * URLs, and local development. Anything else is a store's own domain.
 */
export function isPosHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    POS_HOSTNAMES.includes(host) ||
    POS_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1"
  );
}

/**
 * Turns what the owner typed ("https://www.MiTienda.com/") into the domain
 * a store is stored and looked up by ("mitienda.com"): lowercase, without
 * scheme, path, trailing dot or a leading `www.`, which Vercel redirects to
 * the bare domain anyway. A port is kept, so isValidStoreDomain refuses it.
 */
export function normalizeStoreDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/\.$/, "")
    .replace(/^www\./, "");
}

const DOMAIN_PATTERN =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** Whether a normalized domain can be a store's: a hostname that is not the POS's. */
export function isValidStoreDomain(domain: string): boolean {
  return DOMAIN_PATTERN.test(domain) && !isPosHost(domain);
}

/** The store a request to this hostname is for: its domain, as stored. */
export function storefrontHostKey(hostname: string): string {
  return normalizeStoreDomain(hostname);
}

/**
 * Paths that keep their meaning on a store's domain: the API (the Mercado
 * Pago webhook), the version probe, and `/store/…` itself, so a link to
 * `/store/<address>/order/<id>` (what Mercado Pago returns to, for an order
 * placed before the store had a domain) still opens. Server functions and
 * static files never reach the router.
 */
function keepsPath(pathname: string): boolean {
  return (
    pathname.startsWith("/api/") ||
    pathname === "/version" ||
    pathname === "/store" ||
    pathname.startsWith("/store/")
  );
}

/**
 * The router's URL rewrite for stores on their own domain: on such a host,
 * `/x` is read as `/store/<domain>/x`, and a link to any `/store/<address>/x`
 * is written as `/x`. On the POS's hosts nothing changes.
 */
export const storefrontRewrite: LocationRewrite = {
  input: ({ url }) => {
    if (isPosHost(url.hostname) || keepsPath(url.pathname)) return undefined;
    const next = new URL(url);
    const rest = url.pathname === "/" ? "" : url.pathname;
    next.pathname = `/store/${storefrontHostKey(url.hostname)}${rest}`;
    return next;
  },
  output: ({ url }) => {
    if (isPosHost(url.hostname)) return undefined;
    const match = /^\/store\/[^/]+(\/.*)?$/.exec(url.pathname);
    if (!match) return undefined;
    const next = new URL(url);
    next.pathname = match[1] ?? "/";
    return next;
  },
};

/**
 * The canonical URL of a store page whose store has its own domain: the
 * same page at the root of the domain, whichever host served it, so search
 * engines index one address while /store/<address> keeps working (on
 * pos.sur.uno it serves until the domain is set up in Vercel, and carts
 * saved there stay there). `pathname` is the router's internal one.
 */
export function canonicalStoreUrl(domain: string, pathname: string): string {
  const rest = pathname.replace(/^\/store\/[^/]+/, "").replace(/\/$/, "");
  return `https://${domain}${rest === "" ? "/" : rest}`;
}
