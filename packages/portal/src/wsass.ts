import type { Page } from "playwright-core";
import { assertCuit, assertWsass, holderName, readCuit } from "./navigation.ts";
import type { Holder } from "./approval.ts";

export type Service = "wsfe" | "ws_sr_constancia_inscripcion";

// WSASS renders an empty result on the original form. The iframe can still
// be on that document after click() resolves. Wait for the postback before
// reading the certificate or navigating away to verify a grant.
async function waitForResult(page: Page, screen: string) {
  const frame = page.frame({ name: "mainIframe" });
  if (!frame) throw new Error("Missing WSASS frame");
  await frame.waitForFunction(() =>
    Boolean(document.querySelector<HTMLTextAreaElement>("#txtResultado")?.value.trim()),
  );
  assertWsass(page, screen);
}

export async function testingOwner(page: Page) {
  await page.getByRole("link", { name: "Nuevo Certificado", exact: true }).click();
  const form = page.frameLocator("#mainIframe");
  await form.locator("#txtCSR").waitFor();
  assertWsass(page, "crearcomputador");
  const cuit = readCuit(await form.locator("#lblCuit").innerText());
  return { cuit, name: holderName(await page.locator("#lb_user").innerText()) };
}

export async function issueTesting(page: Page, holder: Holder, csrPem: string) {
  const form = page.frameLocator("#mainIframe");
  assertWsass(page, "crearcomputador");
  assertCuit(await form.locator("#lblCuit").innerText(), holder.cuit);
  await form.locator("#txtAliasComputador").fill(holder.alias);
  await form.locator("#txtCSR").fill(csrPem);
  assertWsass(page, "crearcomputador");
  await form.getByRole("button", { name: "Crear DN y obtener certificado", exact: true }).click();
  await waitForResult(page, "crearcomputador");
  return (await form.locator("#txtResultado").inputValue()).trim();
}

export async function authorizeTesting(page: Page, holder: Holder, service: Service) {
  await page.getByRole("link", { name: "Crear autorización a servicio", exact: true }).click();
  const form = page.frameLocator("#mainIframe");
  await form.locator("#cboAlias").waitFor();
  assertWsass(page, "crearautorizacion");
  assertCuit(await form.locator("#lblCuitAutorizante").innerText(), holder.cuit);
  await form.locator("#cboAlias").selectOption({ value: holder.alias });
  await form.locator("#txtCuitRepresentado").fill(holder.cuit);
  await form.locator("#cboServicios").selectOption({ value: service });
  assertWsass(page, "crearautorizacion");
  if (
    (await form.locator("#cboAlias").inputValue()) !== holder.alias ||
    (await form.locator("#txtCuitRepresentado").inputValue()) !== holder.cuit ||
    (await form.locator("#cboServicios").inputValue()) !== service
  )
    throw new Error("Grant details changed");
  await form.getByRole("button", { name: "Crear autorización de acceso", exact: true }).click();
  await waitForResult(page, "crearautorizacion");

  // Verify the grant in the list instead of interpreting free-form success text.
  await page.getByRole("link", { name: "Autorizaciones", exact: true }).click();
  const row = form
    .locator("#gvAutorizaciones tr")
    .filter({ hasText: holder.alias })
    .filter({ hasText: service });
  await row.waitFor();
  assertWsass(page, "autorizacionesdecuit");
  const cells = (await row.locator("td").allInnerTexts()).map((value) => value.trim());
  if (cells[2] !== holder.alias || cells[4] !== service) throw new Error("Unexpected grant");
  assertCuit(cells[3] ?? "", holder.cuit);
}
