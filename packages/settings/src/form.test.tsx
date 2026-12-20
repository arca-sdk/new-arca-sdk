import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ArcaSettingsForm } from "./form";
import { isEncrypted } from "./credentials";
import { reviewFields, type Settings } from "./model";
import { BillingReview } from "./review";

function renderForm(initial: Settings) {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ArcaSettingsForm initial={initial} lookup={vi.fn()} save={vi.fn()} ticketHeader />
    </QueryClientProvider>,
  );
}

describe("ARCA settings form", () => {
  it("offers both lookup and manual entry before the first save", () => {
    const html = renderForm({ configured: false });
    expect(html).toContain("Autocompletar desde ARCA");
    expect(html).toContain("Completar a mano");
    expect(html).toContain('id="certificate"');
    expect(html).toContain('id="privateKey"');
    for (const label of ["Certificado", "Clave privada"]) {
      expect(html).toContain(`aria-label="Elegir archivo — ${label}"`);
      expect(html).toContain(`aria-label="Pegar PEM — ${label}"`);
    }
    expect(html).not.toContain("Guardar configuración");
  });

  it("opens a configured business on its saved values without requesting its key again", () => {
    const html = renderForm({
      configured: true,
      cuit: 20_123_456_786,
      environment: "production",
      pointOfSale: 7,
      hasCertificate: true,
      hasPrivateKey: true,
      issuerIvaCondition: "monotributo",
    });
    expect(html).toContain("Actualizar desde ARCA");
    expect(html).toContain('value="7"');
    expect(html).not.toContain('id="privateKey"');
  });

  it("recognizes both encrypted PKCS#8 and traditional encrypted PEM keys", () => {
    expect(isEncrypted("-----BEGIN ENCRYPTED PRIVATE KEY-----")).toBe(true);
    expect(isEncrypted("-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED")).toBe(true);
    expect(isEncrypted("-----BEGIN PRIVATE KEY-----")).toBe(false);
  });

  it("explains an empty list and keeps restaurant billing independent of ticket fields", () => {
    const fields = reviewFields(
      { configured: false },
      { cuit: "20123456786", environment: "production" },
    );
    const html = renderToStaticMarkup(
      <BillingReview
        fields={fields}
        ticketHeader={false}
        result={{ points: [] }}
        busy={false}
        update={vi.fn()}
      />,
    );
    expect(html).toContain("No hay puntos de venta habilitados para CAE");
    expect(html).not.toContain('id="pointOfSale"');
    expect(html).not.toContain('id="businessName"');
  });
});
