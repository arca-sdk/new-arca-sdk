import type { Page } from "playwright-core";
import { assertAdmin, assertCuit, holderName, readCuit } from "./navigation.ts";
import type { Holder } from "./approval.ts";
import type { Service } from "./wsass.ts";

const represented = "#tblDetalleRelacion_lblRepresentado";
const addAlias = "input#cmdIngresar[src$='agregarAlias.gif' i]";

export async function productionOwner(page: Page) {
  // A legal representative may first need to choose an entity on ARCA.
  await page.locator(addAlias).waitFor({ timeout: 120_000 });
  assertAdmin(page, "verCertificado");
  const label = await page.locator(represented).innerText();
  return { cuit: readCuit(label), name: holderName(label) };
}

export async function issueProduction(page: Page, holder: Holder, csrPem: string) {
  assertAdmin(page, "verCertificado");
  assertCuit(await page.locator(represented).innerText(), holder.cuit);
  await page.locator(addAlias).click();
  await page.locator("#archivo").waitFor();
  assertAdmin(page, "agregarCertificado");
  assertCuit(await page.locator("#lblCuit").innerText(), holder.cuit);
  await page.locator("#txtAliasCertificado").fill(holder.alias);
  await page.locator("#archivo").setInputFiles({
    name: "solicitud.csr",
    mimeType: "application/pkcs10",
    buffer: Buffer.from(csrPem),
  });
  assertAdmin(page, "agregarCertificado");
  await page.locator(addAlias).click();

  // Never fall back to the most recent certificate or another alias.
  const row = page.getByText(holder.alias, { exact: true }).locator("xpath=ancestor::tr[1]");
  const details = row.getByRole("link", { name: "Ver", exact: true });
  await details.waitFor();
  assertAdmin(page, "verCertificado");
  assertCuit(await page.locator(represented).innerText(), holder.cuit);
  await details.click();
  const download = page.locator("input[type=image][alt='Descargar']");
  await download.waitFor();
  assertAdmin(page, "detalleCertificado");
  assertCuit(await page.locator(represented).innerText(), holder.cuit);
  const displayed = page
    .locator("th")
    .filter({ hasText: /^Alias$/ })
    .locator("xpath=following-sibling::td");
  if ((await displayed.innerText()).trim() !== holder.alias) throw new Error("Alias mismatch");
  const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
  try {
    const stream = await file.createReadStream();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > 32_768) throw new Error("Unexpected download");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally {
    await file.delete();
  }
}

const serviceNames = {
  wsfe: /^Facturaci[oó]n Electr[oó]nica(?:\s*\(|$)/i,
  ws_sr_constancia_inscripcion: /^Consulta de constancia de inscripci[oó]n(?:\s*\(|$)/i,
};

async function checkGrant(page: Page, holder: Holder, service: Service) {
  const cuit = page.locator("#cboRepresentado");
  assertCuit(
    await ((await cuit.count()) ? cuit.inputValue() : page.locator("#lblRepresentado").innerText()),
    holder.cuit,
  );
  if (!serviceNames[service].test((await page.locator("#lblServicio").innerText()).trim())) {
    throw new Error("Unexpected service");
  }
}

export async function authorizeProduction(page: Page, holder: Holder, service: Service) {
  const start = page.locator("#cmdNuevaRelacion");
  await start.waitFor({ timeout: 120_000 });
  assertAdmin(page, "main");
  await start.click();
  const who = page.locator("#cboRepresentado");
  await who.waitFor();
  assertAdmin(page, "relationAdd");
  if (await who.isEnabled()) await who.selectOption({ value: holder.cuit });
  assertCuit(await who.inputValue(), holder.cuit);
  await page.locator("#cmdBuscarServicio").click();
  await selectProductionService(page, holder, service);
}

async function selectProductionService(page: Page, holder: Holder, service: Service) {
  await page.locator("#arbol").waitFor();
  assertAdmin(page, "serviceSearch", "serviceSearch2");
  assertCuit(await page.locator("#lblRepresentado").innerText(), holder.cuit);
  for (const id of ["ctrl.afip", "ctrl.org.afip.grp.webservices"]) {
    if (!(await page.locator(`[id="${id}"]`).isVisible())) {
      await page.locator(`td[onclick*="'${id}'"]`).click();
    }
  }
  // The service tree also contains similarly named interactive services.
  await page.locator(`[id="ctrl.org.afip.grp.webservices"] a[href*="'ws://${service}'"]`).click();
  await page.locator("#cmdBuscarUsuario").waitFor();
  assertAdmin(page, "relationAdd");
  await checkGrant(page, holder, service);
  await page.locator("#cmdBuscarUsuario").click();
  const computers = page.locator("#cboComputadoresAdministrados");
  await computers.waitFor();
  assertAdmin(page, "userSearch");
  await checkGrant(page, holder, service);
  // Only the new computer can be selected. Never fill the third-party CUIT.
  await computers.selectOption({ label: holder.alias });

  // ARCA presents the chosen computer and then the complete relationship.
  // Refuse to confirm if a postback changed any element of the grant.
  const confirm = page.locator("input[type=image][src$='/confirmar.gif' i]");
  await confirm.waitFor();
  assertAdmin(page, "userSearch");
  await checkGrant(page, holder, service);
  if (
    (await computers.locator("option:checked").innerText()).trim() !== holder.alias ||
    (await page.locator("#txtRepresentante").inputValue()).trim()
  )
    throw new Error("Unexpected representative");
  await confirm.click();
  await page.locator("#cboRepresentado").waitFor();
  assertAdmin(page, "relationAdd");
  await checkGrant(page, holder, service);
  if (
    !new RegExp(`\\b${holder.alias}\\b`, "i").test(
      await page.locator("#lblRepresentante").innerText(),
    )
  ) {
    throw new Error("Unexpected computer");
  }
  // Capture only a new popup opened by this relationship. A previous
  // receipt may still be open when the operator requests a second service.
  const popup = page.waitForEvent("popup").catch(() => undefined);
  await confirm.click();
  await confirm.waitFor({ state: "hidden" });
  if (new URL(page.url()).pathname.toLowerCase().endsWith("/gomain.aspx")) {
    assertAdmin(page, "goMain");
    const receipt = await popup;
    if (!receipt) throw new Error("Missing authorization receipt");
    await verifyProductionReceipt(receipt, holder, service);
  } else {
    await verifyProductionReceipt(page, holder, service);
  }
}

// This is a read-only check. An ambiguous result must never resubmit a grant.
export async function verifyProductionReceipt(page: Page, holder: Holder, service: Service) {
  await page
    .getByText(/\bF\.?\s*3283\s*\/\s*E\b/i)
    .first()
    .waitFor();
  assertAdmin(page, "formularioF3283E", "relationAdd");
  const text = await page.locator("body").innerText();
  const grant = text.match(/^\s*Tipo de Autorizaci[oó]n\s*:\s*(.+)$/im);
  const cuits = text.match(/\b\d{2}-?\d{8}-?\d\b/g) ?? [];
  if (
    !cuits.some((id) => id.replaceAll("-", "") === holder.cuit) ||
    !grant ||
    !serviceNames[service].test(grant[1]!.trim())
  ) {
    throw new Error("Unexpected authorization receipt");
  }
}
