import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ArcaSettingsForm } from "./form";
import { certificateError, Credentials, isEncrypted } from "./credentials";
import { activeDraft } from "./enrollment";
import { reviewFields, type Settings } from "./model";
import { BillingReview } from "./review";
import type { LookupResult } from "./server";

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
        environment="production"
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

  it("keeps the test point editable without silently assigning 00001 when the catalog is absent", () => {
    const draft = { cuit: "20123456786", environment: "homologacion" as const };
    const result = { manualTestPoint: true as const };
    const fields = reviewFields({ configured: false }, draft, result);
    expect(fields.pointOfSale).toBe("");
    const html = renderToStaticMarkup(
      <BillingReview
        environment={draft.environment}
        fields={fields}
        ticketHeader={false}
        result={result}
        busy={false}
        update={vi.fn()}
      />,
    );
    expect(html).toContain('id="pointOfSale"');
    expect(html).toContain("Usar 00001");
    expect(html).toContain("probá con 00001");
    expect(html).not.toContain("Administración de puntos de venta");
  });

  it("shows a live status while the registry is pending and keeps manual entry available", () => {
    const draft = { cuit: "20123456786", environment: "homologacion" as const };
    const render = (result: LookupResult) =>
      renderToStaticMarkup(
        <BillingReview
          environment={draft.environment}
          fields={reviewFields({ configured: false }, draft)}
          ticketHeader
          result={{ ...result, manualTestPoint: true }}
          busy={false}
          update={vi.fn()}
        />,
      );
    const loading = render({ pendingPadron: Promise.resolve({}) });
    expect(loading).toContain('role="status"');
    expect(loading).toContain("Consultando el padrón");
    expect(loading).toContain("animate-spin");
    expect(loading).toContain("guardar sin esperar");
    const failed = render({ padronError: "El padrón no respondió a tiempo." });
    expect(failed).not.toContain("animate-spin");
    expect(failed).toContain("Padrón de homologación");
    expect(failed).toContain("no respondió a tiempo");
    for (const html of [loading, failed]) {
      expect(html).toContain('id="issuerIvaCondition"');
      expect(html).toContain('id="businessName"');
      expect(html).toContain("Usar 00001");
    }
  });

  it("disallows manual entry when every listed test point is ineligible", () => {
    const draft = { cuit: "20123456786", environment: "homologacion" as const };
    const html = renderToStaticMarkup(
      <BillingReview
        environment={draft.environment}
        fields={reviewFields({ configured: false }, draft)}
        ticketHeader={false}
        result={{ points: [] }}
        busy={false}
        update={vi.fn()}
      />,
    );
    expect(html).toContain("Ninguno de los puntos de venta");
    expect(html).not.toContain("Administración de puntos de venta");
    expect(html).not.toContain('id="pointOfSale"');
  });
});

describe("guided certificate setup", () => {
  const request = { csrPem: "synthetic request", privateKeyPem: "synthetic private key" };
  const manual = {
    cuit: "20123456786",
    environment: "production" as const,
    privateKeyPem: "other key",
    certificatePem: "other cert",
    privateKeyPassphrase: "other password",
  };

  it("starts from settings and keeps fiscal login on ARCA", () => {
    const html = renderForm({ configured: false });
    expect(html).toContain("Necesito un certificado");
    expect(html).toContain('href="https://sur.uno/guias/certificado-arca/"');
    expect(html).not.toContain('type="password"');
  });

  it("offers automatic connection in a local helper without asking for login details", () => {
    const html = renderToStaticMarkup(
      <Credentials
        initial={{ configured: false }}
        draft={{ cuit: "", environment: "homologacion" }}
        onConnect={vi.fn()}
        onEnrollment={vi.fn()}
        update={vi.fn()}
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    expect(html).toContain("Conectar con ARCA");
    expect(html).toContain("Usar mis archivos");
    expect(html).not.toContain('id="privateKey"');
    expect(html).not.toContain('type="password"');
    expect(renderForm({ configured: false })).not.toContain("Conectar con ARCA");
  });

  it("explains hosted sign-in, permissions and recovery before the first connection", () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <ArcaSettingsForm
          initial={{ configured: false }}
          hosted={vi.fn()}
          lookup={vi.fn()}
          save={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(html).toContain("Sur Uno recibe tu clave fiscal");
    expect(html).toContain('id="fiscal-password"');
    expect(html).toContain('type="password"');
    expect(html).toContain("24 horas");
    expect(html).toContain("Recuperar conexión");
    expect(html).toContain("Solicitar a mano");
    expect(html).toContain("Usar mis archivos");
    expect(html).not.toContain('id="privateKey"');
  });

  it("catches a pasted CSR or an incomplete certificate before lookup", () => {
    expect(certificateError("-----BEGIN CERTIFICATE REQUEST-----")).toContain("solicitud");
    expect(certificateError("-----BEGIN CERTIFICATE-----")).toContain("completo");
    expect(
      certificateError("-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----"),
    ).toBeUndefined();
    expect(certificateError(undefined)).toBeUndefined();
  });

  it.each(["homologacion", "production"] as const)(
    "shows only the matching %s instructions and never renders the generated key",
    (environment) => {
      const html = renderToStaticMarkup(
        <Credentials
          initial={{
            configured: true,
            environment,
            cuit: Number(manual.cuit),
            hasPrivateKey: true,
            hasCertificate: true,
            issuerIvaCondition: "monotributo",
            pointOfSale: 1,
          }}
          draft={{ ...manual, environment }}
          enrollment={request}
          onEnrollment={vi.fn()}
          update={vi.fn()}
          busy={false}
          onBusy={vi.fn()}
        />,
      );
      const production = environment === "production";
      expect(html).toContain(production ? "Descargar solicitud (.csr)" : "Copiar solicitud");
      expect(html).toContain(production ? "Agregar alias" : "Crear DN y obtener certificado");
      expect(html).not.toContain(production ? "WSASS" : "Agregar alias");
      expect(html).toContain('href="https://auth.afip.gob.ar/contribuyente_/login.xhtml"');
      expect(html).toContain('aria-label="Elegir archivo — Certificado"');
      expect(html).not.toContain("Se conserva");
      expect(html).not.toContain('id="privateKey"');
      expect(html).not.toContain('type="password"');
      expect(html).not.toContain(request.privateKeyPem);
      expect(html).not.toContain(manual.privateKeyPassphrase);
    },
  );

  it("uses only the new pair for lookup and save, preserving the original draft on cancel", () => {
    const identity = { cuit: manual.cuit, environment: manual.environment };
    expect(activeDraft(manual, "prepare")).toEqual(identity);
    expect(activeDraft(manual, request)).toEqual({
      ...identity,
      privateKeyPem: request.privateKeyPem,
    });
    expect(activeDraft(manual, { ...request, certificatePem: "new cert" })).toEqual({
      ...identity,
      privateKeyPem: request.privateKeyPem,
      certificatePem: "new cert",
    });
    expect(activeDraft(manual)).toBe(manual);
  });
});
