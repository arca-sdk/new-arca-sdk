import type { BrowserContext, Page } from "playwright-core";

export const login = "https://auth.afip.gob.ar/contribuyente_/login.xhtml";
const portal = /^https:\/\/portalcf\.cloud\.(afip|arca)\.gob\.ar\/portal\/app\//;
const admin = /^https:\/\/serviciosweb\.(afip|arca)\.gob\.ar\/clavefiscal\/adminrel\//i;
const testing = /^https:\/\/wsass-homo\.(afip|arca)\.gob\.ar\/wsass\/portal\//i;
const services = {
  certificates: /^\s*Administración de Certificados Digitales\s*$/i,
  relationships: /^\s*Administrador de Relaciones de Clave Fiscal\s*$/i,
  wsass: /^\s*WSASS\s*-/i,
};

export function isArcaNavigation(url: string): boolean {
  return url === "about:blank" || /^https:\/\/(?:[a-z0-9-]+\.)*(?:afip|arca)\.gob\.ar\//i.test(url);
}

export interface Portal {
  home: Page;
  origin: string;
}

// WSASS sometimes identifies the operator only by CUIT. Capture the paired
// name on the authenticated portal before a service can reuse its tab.
export async function portalHolder(home: Page) {
  if (!portal.test(home.url())) return;
  const account = await home.locator("#usernav .numeroCuit").evaluateAll((nodes) => {
    const number = nodes[0];
    const label = number?.previousElementSibling;
    if (nodes.length !== 1 || !number || !label?.matches("strong.text-primary")) return;
    return { number: number.textContent ?? "", name: label.textContent ?? "" };
  });
  if (!account || !portal.test(home.url())) return;
  const name = account.name.replace(/\s+/g, " ").trim();
  if (!name || !/\p{L}/u.test(name)) return;
  try {
    return { cuit: readCuit(account.number), name };
  } catch {
    // An absent or ambiguous account cannot supply a certificate subject.
    return;
  }
}

export async function signIn(context: BrowserContext): Promise<Portal> {
  // Only navigation URLs are checked. Never inspect login inputs, session
  // cookies or challenge content. Do not record traces or screenshots.
  const page = await context.newPage();
  await page.goto(login, { waitUntil: "domcontentloaded" });
  return waitForPortal(page, 300_000);
}

export async function waitForPortal(page: Page, timeout: number): Promise<Portal> {
  await page.waitForURL(portal, { timeout, waitUntil: "domcontentloaded" });
  await page.locator("#buscadorInput").waitFor();
  if (!portal.test(page.url())) throw new Error("Unexpected sign-in redirect");
  await page.context().route("**/*", (route) => {
    const request = route.request();
    return request.isNavigationRequest() && !isArcaNavigation(request.url())
      ? route.abort()
      : route.fallback();
  });
  return { home: page, origin: new URL(page.url()).origin };
}

/** ARCA can reuse the portal tab or open a service in its own popup. */
export async function openService(
  { home, origin }: Portal,
  service: keyof typeof services,
): Promise<Page> {
  const context = home.context();
  await home.goto(origin + "/portal/app/mis-servicios", { waitUntil: "domcontentloaded" });
  const card = home.locator("a.panel h3").filter({ hasText: services[service] });
  await card.waitFor();
  if (!portal.test(home.url())) throw new Error("Unexpected portal");
  const before = new Set(context.pages());
  await card.click();
  const expected = service === "wsass" ? testing : admin;
  const until = Date.now() + 25_000;
  while (Date.now() < until) {
    const target = context
      .pages()
      .find((p) => (p === home || !before.has(p)) && expected.test(p.url()));
    if (target) return target;
    await home.waitForTimeout(100);
  }
  throw new Error("Service did not open");
}

export function assertAdmin(page: Page, ...screens: string[]): void {
  const url = page.url();
  const path = new URL(url).pathname.toLowerCase();
  if (
    !admin.test(url) ||
    !screens.some((name) => path === "/clavefiscal/adminrel/" + name.toLowerCase() + ".aspx")
  ) {
    throw new Error("Unexpected administration screen");
  }
}

export function assertWsass(page: Page, screen: string): void {
  const url = page.frame({ name: "mainIframe" })?.url();
  if (
    !testing.test(page.url()) ||
    !url ||
    !testing.test(url) ||
    !new URL(url).pathname.toLowerCase().endsWith("/autoservicio/" + screen + ".aspx")
  ) {
    throw new Error("Unexpected WSASS screen");
  }
}

export function readCuit(text: string): string {
  const numbers = [...text.matchAll(/\b\d{2}-?\d{8}-?\d\b/g)];
  if (numbers.length !== 1) throw new Error("Missing or ambiguous CUIT");
  return numbers[0]![0].replaceAll("-", "");
}

export function assertCuit(text: string, expected: string): void {
  if (readCuit(text) !== expected) throw new Error("Different certificate holder");
}

export function holderName(text: string): string {
  return text
    .replace(/\[?\d{2}-?\d{8}-?\d\]?/g, "")
    .replace(/^\s*(?:CUIT|usuario)\s*:?\s*/i, "")
    .trim();
}
