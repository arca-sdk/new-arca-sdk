import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { normalizeCuit } from "@arca-sdk/core";
import { enrollSignedIn, type ConnectionResult, type PendingEnrollment } from "./index.ts";
import { isArcaNavigation, login, waitForPortal } from "./navigation.ts";

export interface HostedLogin {
  cuit: string;
  environment: "homologacion" | "production";
  password: string;
  padron: boolean;
  consent: true;
}

export async function launchHeadless(executablePath: string) {
  // Do not inherit Clerk, Convex, telemetry or encryption secrets. Keep web
  // security, certificate verification and site isolation enabled.
  const env: Record<string, string> = {};
  for (const name of ["PATH", "TMPDIR", "LD_LIBRARY_PATH", "FONTCONFIG_PATH", "LANG"]) {
    if (process.env[name]) env[name] = process.env[name]!;
  }
  return chromium.launch({
    executablePath,
    env,
    headless: true,
    chromiumSandbox: process.env.VERCEL !== "1",
    args: ["--disable-webgl", "--disable-gpu", "--no-pings"],
    timeout: 20_000,
  });
}

const authOrigin = new URL(login).origin;

async function assertLoginForm(page: Page) {
  const form = await page.locator("form#F1").evaluate((element) => {
    const form = element as HTMLFormElement;
    return { action: form.action, method: form.method, origin: location.origin };
  });
  const target = new URL(form.action);
  if (
    form.origin !== authOrigin ||
    target.origin !== authOrigin ||
    !target.pathname.startsWith("/contribuyente_/") ||
    form.method !== "post"
  )
    throw new Error("Unexpected login form");
}

/** One interactive user request, one attempt. Never resubmit or solve a challenge. */
async function hostedSignIn(context: BrowserContext, input: HostedLogin) {
  await context.route("**/*", (route) => {
    const url = route.request().url();
    return isArcaNavigation(url) ? route.fallback() : route.abort();
  });
  await context.routeWebSocket("**/*", (socket) => socket.close());
  const page = await context.newPage();
  await page.goto(login, { waitUntil: "domcontentloaded" });
  await assertLoginForm(page);
  await page.locator('form#F1 input[name="F1:username"]').fill(input.cuit);
  await page.locator('form#F1 input[name="F1:btnSiguiente"]').click();
  const password = page.locator('form#F1 input[type="password"]');
  await password.waitFor();
  await assertLoginForm(page);
  const submit = page
    .locator('form#F1 input[type="submit"]:visible, form#F1 button[type="submit"]:visible')
    .and(page.getByRole("button", { name: /^(ingresar|iniciar sesión)$/i }));
  await submit.waitFor();
  if ((await submit.getAttribute("formaction")) !== null)
    throw new Error("Unexpected submit target");
  await password.fill(input.password);
  await assertLoginForm(page);
  await submit.click();
  return waitForPortal(page, 20_000);
}

export async function connectHosted(
  input: HostedLogin,
  options: {
    launch: () => Promise<Browser>;
    checkpoint: (draft: PendingEnrollment) => Promise<void>;
    signal: AbortSignal;
  },
): Promise<ConnectionResult> {
  const cancelled = { status: "cancelled" } as const;
  let browser: Browser | undefined;
  const close = () => {
    void browser?.close().catch(() => {});
  };
  const { signal } = options;
  let message = "No se pudo iniciar la conexión. Volvé a intentar o usá la guía.";
  try {
    if (signal.aborted) return cancelled;
    if (
      !input.consent ||
      !input.password ||
      !/^\d{11}$/.test(input.cuit) ||
      String(normalizeCuit(input.cuit)) !== input.cuit ||
      !["production", "homologacion"].includes(input.environment) ||
      process.env.PWDEBUG ||
      process.env.DEBUG?.includes("pw:") ||
      process.env.DEBUG === "*"
    )
      return { status: "error", message: "Revisá el CUIT, los permisos y el entorno." };
    browser = await options.launch();
    if (signal.aborted) return cancelled;
    signal.addEventListener("abort", close, { once: true });
    const context = await browser.newContext({
      locale: "es-AR",
      serviceWorkers: "block",
      acceptDownloads: true,
    });
    context.setDefaultTimeout(12_000);
    context.setDefaultNavigationTimeout(25_000);
    message =
      "No se completó el ingreso. Revisá tus datos en ARCA. Si te pide otra verificación, usá la guía.";
    const portal = await hostedSignIn(context, input);
    const { cuit, environment, padron } = input;
    return await enrollSignedIn(
      portal,
      { cuit, environment },
      async (holder) => ({ organization: holder.name, padron }),
      async (draft) => {
        signal.throwIfAborted();
        await options.checkpoint(draft);
        signal.throwIfAborted();
      },
    );
  } catch {
    // Playwright errors can include credentials, request bodies and portal URLs.
    return signal.aborted ? cancelled : { status: "error", message };
  } finally {
    signal.removeEventListener("abort", close);
    await browser?.close().catch(() => {});
  }
}
