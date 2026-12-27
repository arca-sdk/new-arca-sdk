import { existsSync } from "node:fs";
import forge from "node-forge";
import { chromium, type Browser } from "playwright-core";
import { describe, expect, it, vi } from "vitest";
import { connectHosted } from "../src/hosted.ts";
import { cuit, fixture } from "./fixture.ts";

const input = {
  environment: "homologacion",
  cuit,
  password: "test-only-credential",
  padron: true,
  consent: true,
} as const;

async function isolated(
  login: "accept" | "refuse" | "foreign-action" = "accept",
  fault?: Parameters<typeof fixture>[1],
) {
  const browser = await chromium.launch({ channel: "chromium", headless: true });
  const context = await browser.newContext();
  const state = await fixture(context, fault, login);
  let submissions = 0;
  context.on("request", (request) => {
    if (request.postData()?.includes(input.password)) submissions++;
  });
  const launch = async () =>
    ({
      newContext: async () => context,
      close: () => browser.close(),
    }) as unknown as Browser;
  return { launch, state, browser, submissions: () => submissions };
}

describe.skipIf(!existsSync(chromium.executablePath()))("hosted enrollment", () => {
  it.each(["homologacion", "production"] as const)(
    "signs in once, checkpoints before issuing and closes %s",
    async (environment) => {
      const run = await isolated();
      const checkpoints: number[] = [];
      const result = await connectHosted(
        { ...input, environment },
        {
          launch: run.launch,
          signal: new AbortController().signal,
          checkpoint: async (draft) => {
            checkpoints.push(run.state.issued);
            expect(JSON.stringify(draft)).not.toContain(input.password);
            expect(!!draft.request.certificatePem).toBe(run.state.issued === 1);
          },
        },
      );
      expect(run.browser.isConnected()).toBe(false);
      expect(checkpoints).toEqual([0, 1]);
      expect(result.status).toBe("connected");
      if (result.status !== "connected") throw new Error("No certificate request");
      const csr = forge.pki.certificationRequestFromPem(result.request.csrPem);
      const name = forge.util.decodeUtf8(csr.subject.getField("O").value);
      expect(name).toBe(environment === "homologacion" ? "García Ana" : "Comercio");
      expect(run.submissions()).toBe(1);
      expect(run.state).toEqual({
        issued: 1,
        grants: ["wsfe", "ws_sr_constancia_inscripcion"],
        sentPrivateKey: false,
      });
      expect(JSON.stringify(result)).not.toContain(input.password);
    },
    20_000,
  );

  it.each(["missing-account", "other-account", "ambiguous-account"] as const)(
    "does not issue when WSASS shows only the CUIT and the portal has %s",
    async (fault) => {
      const run = await isolated("accept", fault);
      const checkpoint = vi.fn();
      const result = await connectHosted(input, {
        launch: run.launch,
        signal: new AbortController().signal,
        checkpoint,
      });
      expect(result).toMatchObject({
        status: "error",
        message: expect.stringContaining("Solicitar a mano"),
      });
      expect(checkpoint).not.toHaveBeenCalled();
      expect(run.state.issued).toBe(0);
      expect(run.state.grants).toEqual([]);
    },
    10_000,
  );

  it("stops before requesting a certificate on a failed checkpoint", async () => {
    const run = await isolated();
    const result = await connectHosted(input, {
      launch: run.launch,
      checkpoint: async () => {
        throw new Error(input.password);
      },
      signal: new AbortController().signal,
    });
    expect(run.browser.isConnected()).toBe(false);
    expect(result.status).toBe("error");
    expect(JSON.stringify(result)).not.toContain(input.password);
    expect(run.state.issued).toBe(0);
  }, 10_000);

  it("rejects a foreign form before sending a password", async () => {
    const run = await isolated("foreign-action");
    const result = await connectHosted(input, {
      launch: run.launch,
      signal: new AbortController().signal,
      checkpoint: vi.fn(),
    });
    expect(result.status).toBe("error");
    expect(run.submissions()).toBe(0);
    expect(run.state.issued).toBe(0);
    expect(run.browser.isConnected()).toBe(false);
  });

  it("waits for a challenge only until cancellation, without retrying", async () => {
    const run = await isolated("refuse");
    const controller = new AbortController();
    const waiting = connectHosted(input, {
      launch: run.launch,
      signal: controller.signal,
      checkpoint: vi.fn(),
    });
    try {
      await vi.waitFor(() => expect(run.submissions()).toBe(1), { timeout: 4_000 });
    } finally {
      controller.abort();
    }
    expect(await waiting).toEqual({ status: "cancelled" });
    expect(run.submissions()).toBe(1);
    expect(run.state.issued).toBe(0);
    expect(run.browser.isConnected()).toBe(false);
  }, 10_000);
});
