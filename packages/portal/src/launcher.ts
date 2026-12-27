import { isSettingsPage } from "./bridge.ts";
import { connectArca, launchBrowser } from "./index.ts";

// A single local tab can request enrollment. No open ports, session export,
// persistent browser profile or credentials in command-line arguments.
const app = new URL(process.argv[2] ?? "https://pos.sur.uno");
const settings = new URL("/settings", app.origin);
if (!isSettingsPage(app.origin, settings.href)) throw new Error("Usá HTTPS o localhost.");
const browser = await launchBrowser();
try {
  const page = await browser.newPage({ locale: "es-AR" });
  let active: AbortController | undefined;
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame() && !isSettingsPage(app.origin, frame.url())) active?.abort();
  });
  await page.exposeBinding("arcaConnect", async ({ frame }, request) => {
    if (frame !== page.mainFrame() || !isSettingsPage(app.origin, frame.url())) {
      return { status: "error", message: "Página no autorizada." };
    }
    if (request === "cancel") {
      active?.abort();
      return { status: "cancelled" };
    }
    if (active) return { status: "error", message: "Ya hay una conexión en curso." };
    active = new AbortController();
    try {
      const result = await connectArca(request, { appOrigin: app.origin, signal: active.signal });
      await page.bringToFront();
      return result;
    } finally {
      active = undefined;
    }
  });
  page.on("close", () => active?.abort());
  await page.goto(settings.href, { waitUntil: "domcontentloaded" });
  if (!page.isClosed()) await page.waitForEvent("close", { timeout: 0 });
} finally {
  await browser.close();
}
