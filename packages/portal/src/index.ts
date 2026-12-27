import { createPrivateKey, randomBytes, X509Certificate } from "node:crypto";
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import { generateCertificateRequest } from "@arca-sdk/core/certificate";
import { type Approval, type Holder, review } from "./approval.ts";
import { isSettingsPage, type ConnectionRequest, type ConnectionResult } from "./bridge.ts";
import { openService, portalHolder, signIn, type Portal } from "./navigation.ts";
import { authorizeProduction, issueProduction, productionOwner } from "./production.ts";
import { authorizeTesting, issueTesting, testingOwner, type Service } from "./wsass.ts";

export type { ConnectionRequest, ConnectionResult } from "./bridge.ts";

export async function launchBrowser(): Promise<Browser> {
  // Never attach to a running browser or use the operator's regular profile.
  for (const channel of [undefined, "chrome", "msedge"]) {
    try {
      return await chromium.launch({ channel, headless: false, chromiumSandbox: true });
    } catch {
      // A packaged app may have system Chrome/Edge but no Playwright download.
    }
  }
  throw new Error("No se pudo abrir Chromium. Instalá Chrome o Edge y volvé a intentar.");
}

function verifiedPem(pem: string | Buffer, key: string, cuit: string): string {
  const cert = new X509Certificate(pem);
  if (
    !cert.checkPrivateKey(createPrivateKey(key)) ||
    !cert.subject.split("\n").some((line) => line === "serialNumber=CUIT " + cuit) ||
    cert.validToDate.getTime() <= Date.now() ||
    cert.validFromDate.getTime() > Date.now()
  ) {
    throw new Error("Certificate does not match this request");
  }
  // Only the parsed certificate, never extra content from a portal response.
  return cert.toString();
}

/** Lower-level API for an isolated, caller-owned context and local approval UI. */
export async function enroll(
  context: BrowserContext,
  request: ConnectionRequest,
  approve: (holder: Holder) => Promise<Approval | null>,
): Promise<ConnectionResult> {
  try {
    return await enrollSignedIn(await signIn(context), request, approve);
  } catch {
    return {
      status: "error",
      message: "No se completó el ingreso a ARCA. Volvé a intentar o usá la guía.",
    };
  }
}

export type PendingEnrollment = Extract<ConnectionResult, { request: unknown }>;

/** Both entry points verify the same holder, certificate and individual grants. */
export async function enrollSignedIn(
  portal: Portal,
  request: ConnectionRequest,
  approve: (holder: Holder) => Promise<Approval | null>,
  checkpoint?: (draft: PendingEnrollment) => Promise<void>,
): Promise<ConnectionResult> {
  let message = "No se pudo preparar la conexión con ARCA.";
  let partial: PendingEnrollment | undefined;
  try {
    const production = request.environment === "production";
    if (!production && request.environment !== "homologacion")
      throw new Error("Invalid environment");
    message = production
      ? "No se pudo abrir Administración de Certificados Digitales. Revisá si tenés habilitado el servicio."
      : "No se pudo abrir WSASS. Revisá si tenés habilitado el servicio de homologación.";
    const account = production ? undefined : await portalHolder(portal.home);
    const page = await openService(portal, production ? "certificates" : "wsass");
    const owner = await (production ? productionOwner(page) : testingOwner(page));
    const { cuit } = owner;
    if (request.cuit && request.cuit !== cuit) {
      return {
        status: "error",
        message:
          "El CUIT seleccionado en ARCA no coincide con el de la configuración. No se solicitó ningún certificado.",
      };
    }
    const name = owner.name || (account?.cuit === cuit ? account.name : "");
    const alias = "arca" + randomBytes(6).toString("hex");
    const holder = { cuit, name, alias, environment: request.environment };
    const approval = await approve(holder);
    if (!approval) return { status: "cancelled" };
    if (!approval.organization.trim()) {
      return {
        status: "error",
        message:
          "ARCA no mostró el nombre del titular para este CUIT. Elegí «Solicitar a mano» para ingresarlo. No se solicitó ningún certificado.",
      };
    }
    message = "No se pudo preparar la solicitud. No se solicitó ningún certificado.";
    const pair = await generateCertificateRequest({
      cuit,
      organization: approval.organization,
      alias,
    });
    // A timeout can mean the request succeeded. Keep the matching key and
    // alias for manual recovery. Never issue a second request on a retry.
    const draft = {
      status: "incomplete",
      cuit,
      alias,
      padron: approval.padron,
      request: pair,
    } as const;
    message =
      "No pudimos proteger la clave para recuperar la conexión. No se solicitó el certificado.";
    await checkpoint?.(draft);
    partial = draft;
    message =
      "No pudimos verificar el certificado. Antes de volver a solicitarlo, buscá el alias en ARCA y recuperá el certificado si ya se creó.";
    const pem = await (production ? issueProduction : issueTesting)(page, holder, pair.csrPem);
    partial.request.certificatePem = verifiedPem(pem, pair.privateKeyPem, cuit);
    message = "El certificado se creó. Revisá los permisos antes de continuar.";
    await checkpoint?.(partial);

    const services: Service[] = ["wsfe"];
    if (approval.padron) services.push("ws_sr_constancia_inscripcion");
    for (const service of services) {
      message =
        service === "wsfe"
          ? "Ya tenés el certificado. Revisá en ARCA la autorización de Facturación Electrónica antes de continuar."
          : "Ya tenés el certificado. Revisá en ARCA la autorización de Constancia de Inscripción o completá los datos a mano.";
      if (production) {
        await authorizeProduction(await openService(portal, "relationships"), holder, service);
      } else {
        await authorizeTesting(page, holder, service);
      }
    }
    return { ...partial, status: "connected" };
  } catch {
    // Playwright errors can include page content, identifiers and URLs.
    return partial ? { ...partial, message } : { status: "error", message };
  }
}

/** Interactive desktop entry point. Close the temporary profile on every path. */
export async function connectArca(
  request: ConnectionRequest,
  options: { appOrigin: string; signal?: AbortSignal },
): Promise<ConnectionResult> {
  const { signal, appOrigin } = options;
  if (
    !isSettingsPage(appOrigin, appOrigin + "/settings") ||
    !request ||
    !["production", "homologacion"].includes(request.environment) ||
    (request.cuit !== undefined &&
      (typeof request.cuit !== "string" || !/^\d{11}$/.test(request.cuit)))
  ) {
    return { status: "error", message: "Revisá el entorno y los 11 dígitos del CUIT." };
  }
  let browser: Browser | undefined;
  const close = () => {
    void browser?.close().catch(() => {});
  };
  const timer = setTimeout(close, 10 * 60_000);
  try {
    browser = await launchBrowser();
    if (signal?.aborted) return { status: "cancelled" };
    signal?.addEventListener("abort", close, { once: true });
    const context = await browser.newContext({
      locale: "es-AR",
      serviceWorkers: "block",
      acceptDownloads: true,
    });
    context.setDefaultTimeout(15_000);
    context.setDefaultNavigationTimeout(35_000);
    const result = await enroll(context, request, (holder) => review(browser!, appOrigin, holder));
    if (result.status === "error" && signal?.aborted) return { status: "cancelled" };
    return result;
  } catch {
    return {
      status: "error",
      message:
        "No se pudo abrir el navegador del asistente. Verificá que tengas Chrome o Edge instalado.",
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", close);
    await browser?.close().catch(() => {});
  }
}
