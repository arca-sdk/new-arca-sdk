import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SUBSCRIPTION_PRICE_ARS, TRIAL_DAYS } from "@arca-sdk/pos-plan";
import { build } from "vite";

async function renderPages() {
  const { output } = await build({ logLevel: "silent", build: { write: false } });
  return Object.fromEntries(
    output.filter((asset) => asset.fileName.endsWith(".html"))
      .map(({ fileName, source }) => [fileName, source]),
  );
}

// Override any developer's .env.local in this test process.
function publishedPages(email = "contacto@example.org") {
  process.env.VERCEL_ENV = "production";
  process.env.LANDING_NAME = "Prueba & Equipo";
  process.env.LANDING_CUIT = "30000000000";
  process.env.LANDING_EMAIL = email;
  return renderPages();
}

test("the published pages include the same public identity and plan without JavaScript", async () => {
  const pages = await publishedPages();
  assert.deepEqual(Object.keys(pages).sort(), ["guias/certificado-arca/index.html", "index.html", "privacidad/index.html", "terminos/index.html"]);
  for (const html of Object.values(pages)) {
    assert.match(html, /Prueba &amp; Equipo/);
    assert.match(html, /30-00000000-0/);
    assert.match(html, /mailto:contacto@example.org/);
    assert.match(html, /href="https:\/\/pos\.sur\.uno\/">Ingresar/);
    assert.match(html, /<header>.*href="https:\/\/pos\.sur\.uno\/sign-up">Prueba gratis.*<\/header>/s);
    assert.doesNotMatch(html, /{{|noindex/);
  }
  assert.match(pages["index.html"], /Sistema de punto de venta/);
  const hero = pages["index.html"].match(/<section class="poster">.*?<\/section>/s);
  const trial = `${TRIAL_DAYS} días`;
  const price = `$${SUBSCRIPTION_PRICE_ARS.toLocaleString("es-AR")} ARS`;
  assert.ok(hero[0].includes(`href="https://pos.sur.uno/sign-up">Probá ${trial} gratis`));
  assert.match(hero[0], /Probá la caja/);
  assert.match(hero[0], /Ticket de prueba · Sin valor fiscal/);
  const offer = pages["index.html"].match(/<section id="precio">.*?class="button signup"/s)?.[0];
  assert.ok(offer?.includes(`<strong>${price}</strong> por mes`), "show the monthly price before signup");
  for (const html of [offer, pages["terminos/index.html"]]) {
    assert.ok(html.includes(price));
    assert.ok(html.includes(trial));
    assert.match(html, /Rebill/);
  }
});

test("public features and share previews include their images in static HTML", async () => {
  const home = (await publishedPages())["index.html"];
  assert.doesNotMatch(home, /tienda online|mercado pago/i);
  assert.match(home, /property="og:title" content="Sur Uno/);
  assert.match(home, /property="og:description" content="[^"]+"/);
  assert.match(home, /property="og:image" content="https:\/\/sur\.uno\/sur-uno\.png"/);
  const preview = readFileSync(new URL("public/sur-uno.png", import.meta.url));
  // The width and height in the PNG header must match the social card.
  assert.deepEqual([preview.readUInt32BE(16), preview.readUInt32BE(20)], [1200, 630]);
  for (const name of ["ventas", "stock", "catalogo", "factura", "cierre"]) {
    const path = `/capturas/${name}.png`;
    assert.ok(home.includes(`href="${path}"`));
    assert.ok(home.includes(`src="${path}"`));
    assert.ok(readFileSync(new URL(`public${path}`, import.meta.url)).length > 0);
  }
});

test("contact links encode the recipient separately from the subject and visible address", async () => {
  const pages = await publishedPages("ventas#ar?info&cobros@example.org");
  for (const html of Object.values(pages)) {
    assert.match(html, />ventas#ar\?info&amp;cobros@example\.org<\/a>/);
    const links = [...html.matchAll(/href="mailto:([^"]+)"/g)];
    assert.ok(links.length > 0);
    for (const [, link] of links) {
      assert.equal(link.split("?")[0], "ventas%23ar%3Finfo%26cobros@example.org");
    }
  }
  assert.match(pages["index.html"], /@example\.org\?subject=Baja%20de%20Sur%20Uno/);
});

test("incomplete contact details only allow a clearly marked preview", async () => {
  process.env.LANDING_EMAIL = "";
  process.env.VERCEL_ENV = "preview";
  const pages = await renderPages();
  for (const html of Object.values(pages)) {
    assert.match(html, /noindex/);
    assert.match(html, /Vista previa/);
    assert.match(html, /demo@example.com/);
  }
  process.env.VERCEL_ENV = "production";
  await assert.rejects(renderPages, /LANDING_EMAIL/);
});

test("the ARCA guide works without signing in or running JavaScript", async () => {
  const pages = await publishedPages();
  assert.match(pages["index.html"], /href="\/guias\/certificado-arca\/"/);
  const guide = pages["guias/certificado-arca/index.html"];
  assert.match(guide, /Conectar con ARCA/);
  assert.match(guide, /Recuperar conexión/);
  assert.match(guide, /El servidor de Sur Uno recibe la clave/);
  assert.match(guide, /24 horas/);
  assert.match(guide, /Crear y autorizar/);
  assert.match(guide, /Administración de Certificados Digitales/);
  assert.match(guide, /WSASS/);
  assert.match(guide, /wsfe/);
  assert.match(guide, /ws_sr_constancia_inscripcion/);
  assert.match(guide, /https:\/\/auth\.afip\.gob\.ar\/contribuyente_\/login.xhtml/);
  assert.doesNotMatch(guide, /<form|<input|<script/);
  for (const [, id] of guide.matchAll(/href="#([^"]+)"/g)) {
    assert.ok(guide.includes(`id="${id}"`), `missing guide section ${id}`);
  }
});
