import { existsSync } from "node:fs";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { admin, cuit, fixture, portal, wsass } from "./fixture.ts";
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { review } from "../src/approval.ts";
import { isSettingsPage } from "../src/bridge.ts";
import { enroll } from "../src/index.ts";
import { assertCuit, isArcaNavigation, readCuit } from "../src/navigation.ts";

const origin = "https://app.example.com";
const approve = () => Promise.resolve({ organization: "Comercio de prueba", padron: true });

it("restricts enrollment to the exact first-party settings page", () => {
  expect(isSettingsPage(origin, origin + "/settings")).toBe(true);
  expect(isSettingsPage("http://localhost:3000", "http://localhost:3000/settings/")).toBe(true);
  for (const url of [
    origin + ".example.net/settings",
    origin + "/store",
    origin + "/settings/other",
    "data:,",
    "about:blank",
  ]) {
    expect(isSettingsPage(origin, url)).toBe(false);
  }
  expect(isSettingsPage("http://insecure.test", "http://insecure.test/settings")).toBe(false);
  for (const url of [portal, admin, wsass]) expect(isArcaNavigation(url)).toBe(true);
  for (const url of [
    "https://afip.gob.ar.example.com/",
    "https://afip.gob.ar@other.test/",
    "http://arca.gob.ar/",
    "file:///tmp",
  ]) {
    expect(isArcaNavigation(url)).toBe(false);
  }
});

it("requires one unambiguous business identifier", () => {
  expect(readCuit("Almacén [20-12345678-6]")).toBe(cuit);
  expect(() => assertCuit("20123456786 30222222229", cuit)).toThrow();
  expect(() => assertCuit("30222222229", cuit)).toThrow();
  expect(() => readCuit("Almacén")).toThrow();
});

describe.skipIf(!existsSync(chromium.executablePath()))("offline Chromium enrollment", () => {
  let browser: Browser;
  let context: BrowserContext;
  beforeAll(async () => {
    browser = await chromium.launch({ channel: "chromium", headless: true });
  });
  beforeEach(async () => {
    context = await browser.newContext();
    context.setDefaultTimeout(2000);
  });
  afterEach(async () => {
    await context.close();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it.each(["homologacion", "production"] as const)(
    "connects %s and verifies the issued key",
    async (environment) => {
      const state = await fixture(context);
      const result = await enroll(context, { environment }, approve);
      expect(result.status, "message" in result ? result.message : "").toBe("connected");
      if (result.status !== "connected") throw new Error("Enrollment failed");
      expect(
        new X509Certificate(result.request.certificatePem!).checkPrivateKey(
          createPrivateKey(result.request.privateKeyPem),
        ),
      ).toBe(true);
      expect(state).toEqual({
        issued: 1,
        grants: ["wsfe", "ws_sr_constancia_inscripcion"],
        sentPrivateKey: false,
      });
    },
    15000,
  );

  it("stops before approval on a different represented CUIT", async () => {
    const state = await fixture(context);
    const consent = vi.fn(approve);
    expect(
      (await enroll(context, { environment: "production", cuit: "30222222229" }, consent)).status,
    ).toBe("error");
    expect(consent).not.toHaveBeenCalled();
    expect(state.issued).toBe(0);
  });

  it("cancels before any changes", async () => {
    const state = await fixture(context);
    const result = await enroll(context, { environment: "production" }, async () => null);
    expect(result.status).toBe("cancelled");
    expect(state.issued).toBe(0);
  });

  it("keeps an explicit WSASS holder name in preference to the account header", async () => {
    await fixture(context, "wsass-name");
    const consent = vi.fn(async () => null);
    await enroll(context, { environment: "homologacion" }, consent);
    expect(consent).toHaveBeenCalledWith(expect.objectContaining({ name: "Comercio", cuit }));
  });

  it.each(["wrong-key", "missing-cert", "wrong-grant", "missing-service"] as const)(
    "preserves the request on %s without repeating a write",
    async (fault) => {
      const state = await fixture(context, fault);
      const result = await enroll(context, { environment: "production" }, approve);
      expect(result.status).toBe("incomplete");
      if (result.status !== "incomplete") throw new Error("Expected recovery");
      expect(result.request.certificatePem !== undefined).toBe(
        fault === "wrong-grant" || fault === "missing-service",
      );
      expect(result.request.privateKeyPem).toContain("PRIVATE KEY");
      expect(state.issued).toBe(1);
      expect(state.grants).toEqual([]);
    },
    10000,
  );

  it.each(["unconfirmed", "wrong-receipt-cuit", "wrong-receipt-service"] as const)(
    "stops after %s and keeps the pair",
    async (fault) => {
      const state = await fixture(context, fault);
      const result = await enroll(context, { environment: "production" }, approve);
      expect(result.status).toBe("incomplete");
      expect(state.issued).toBe(1);
      expect(state.grants).toEqual(["wsfe"]);
    },
    10000,
  );

  it("uses a separate local confirmation and only requests the chosen services", async () => {
    const state = await fixture(context);
    const result = await enroll(context, { environment: "homologacion" }, async (holder) => {
      const decision = review(browser, origin, holder);
      await vi.waitFor(() => expect(browser.contexts()[1]?.pages()[0]).toBeDefined(), {
        timeout: 3000,
      });
      const page = browser.contexts()[1]!.pages()[0]!;
      await page.getByText(origin, { exact: true }).waitFor({ timeout: 2000 });
      await page.locator("#approve").click();
      return decision;
    });
    expect(result.status).toBe("connected");
    expect(state.grants).toEqual(["wsfe"]);
  }, 10000);
});
