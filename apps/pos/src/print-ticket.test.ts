import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { build } from "vite";
import { expect, it } from "vitest";
import { buildSaleTicket } from "@arca-sdk/print/lib/receipt";

declare const register: typeof import("./print-ticket.fixture");

// Use the offline Chromium already installed for the portal tests in CI.
it.skipIf(!existsSync(chromium.executablePath()))(
  "previews without printing, blocks checkout and retries the original ticket",
  async () => {
    const bundle = await build({
      configFile: false,
      logLevel: "error",
      define: { "process.env.NODE_ENV": '"development"' },
      build: {
        write: false,
        lib: { entry: "src/print-ticket.fixture.tsx", formats: ["iife"], name: "register" },
      },
    });
    if (!Array.isArray(bundle)) throw new Error("Expected a library build");
    const browser = await chromium.launch({ channel: "chromium" });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(3000);
      await page.route("**/*", (route) =>
        route.fulfill({ contentType: "text/html", body: "<body>" }),
      );
      await page.goto("https://pos.test/");
      await page.addScriptTag({ content: bundle[0].output[0].code });
      await page.evaluate(() => register.render(1));
      await page.getByText("Vista previa").click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText(/TOTAL:.*\$ 1\.00/).waitFor();
      await page.keyboard.press("Control+Enter");
      expect(await page.title()).toBe("");
      expect(await page.evaluate(() => register.jobs)).toEqual([]);

      await page.evaluate(() => register.render(2));
      const print = dialog.getByRole("button", { name: "Imprimir" });
      await print.press("Enter");
      await dialog.getByText("Sin impresora").waitFor();
      await print.press("Enter");
      await dialog.waitFor({ state: "detached" });
      const original = [...buildSaleTicket({ createdAt: 0, amount: 1 }, {}, 80).bytes];
      expect(await page.evaluate(() => register.jobs)).toEqual([original, original]);
      await page.keyboard.press("Control+Enter");
      expect(await page.title()).toBe("charged");
    } finally {
      await browser.close();
    }
  },
  15000,
);
