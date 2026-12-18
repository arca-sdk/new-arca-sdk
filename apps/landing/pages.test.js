import assert from "node:assert/strict";
import test from "node:test";
import { build } from "vite";

async function renderPages() {
  const { output } = await build({ logLevel: "silent", build: { write: false } });
  return Object.fromEntries(
    output.filter((asset) => asset.fileName.endsWith(".html"))
      .map(({ fileName, source }) => [fileName, source]),
  );
}

// These variables override any developer's .env.local in this test process.
test("the published pages include the same public identity and plan without JavaScript", async () => {
  process.env.VERCEL_ENV = "production";
  process.env.LANDING_NAME = "Prueba & Equipo";
  process.env.LANDING_CUIT = "30000000000";
  process.env.LANDING_EMAIL = "contacto@example.org";
  const pages = await renderPages();
  assert.deepEqual(Object.keys(pages).sort(), ["index.html", "privacidad/index.html", "terminos/index.html"]);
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
  assert.match(hero[0], /href="https:\/\/pos\.sur\.uno\/sign-up">Probá 30 días gratis/);
  assert.match(pages["index.html"], /Ticket de prueba · Sin valor fiscal/);
  for (const html of [pages["index.html"], pages["terminos/index.html"]]) {
    assert.match(html, /\$50\.000/);
    assert.match(html, /30 días/);
    assert.match(html, /Rebill/);
  }
});

test("contact links encode the recipient separately from the subject and visible address", async () => {
  process.env.VERCEL_ENV = "production";
  process.env.LANDING_NAME = "Prueba";
  process.env.LANDING_CUIT = "30000000000";
  process.env.LANDING_EMAIL = "ventas#ar?info&cobros@example.org";
  const pages = await renderPages();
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
