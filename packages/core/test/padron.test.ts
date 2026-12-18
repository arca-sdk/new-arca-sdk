import { describe, expect, it, vi } from "vitest";
import { PadronClient } from "../src";

function soapEnvelope(inner: string): string {
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">' +
    `<soap:Body>${inner}</soap:Body>` +
    "</soap:Envelope>"
  );
}

function personaResponse(personaReturn: string): string {
  return soapEnvelope(
    '<ns2:getPersona_v2Response xmlns:ns2="http://a5.soap.ws.server.puc.sr/">' +
      `<personaReturn>${personaReturn}</personaReturn>` +
      "</ns2:getPersona_v2Response>",
  );
}

function fetchReturning(body: string): typeof fetch {
  return vi.fn(async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
}

function createClient(response: string, fetchMock = fetchReturning(response)): PadronClient {
  return new PadronClient({
    cuit: 20_111_111_112,
    auth: { token: "tok", sign: "sig" },
    endpoint: "https://awshomo.arca.gov.ar/sr-padron/webservices/personaServiceA5",
    fetch: fetchMock,
  });
}

describe("PadronClient", () => {
  it("sends an rpc/literal getPersona_v2 with token/sign as plain parameters", async () => {
    const response = personaResponse("<datosGenerales><razonSocial>ACME SA</razonSocial></datosGenerales>");
    const fetchMock = fetchReturning(response);

    await createClient(response, fetchMock).getPersona("30-00000000-7");

    const [url, init] = vi.mocked(fetchMock).mock.calls[0] ?? [];
    const headers = init?.headers as Record<string, string>;

    expect(url).toBe("https://awshomo.arca.gov.ar/sr-padron/webservices/personaServiceA5");
    expect(headers.SOAPAction).toBe('""');
    expect(String(init?.body ?? "")).toContain(
      '<ns1:getPersona_v2 xmlns:ns1="http://a5.soap.ws.server.puc.sr/">' +
        "<token>tok</token><sign>sig</sign>" +
        "<cuitRepresentada>20111111112</cuitRepresentada>" +
        "<idPersona>30000000007</idPersona>" +
        "</ns1:getPersona_v2>",
    );
  });

  it("parses an individual monotributista, composing CABA from provincia 0", async () => {
    const client = createClient(
      personaResponse(
        "<datosGenerales>" +
          "<apellido>PEREZ</apellido><nombre>JUAN</nombre>" +
          "<domicilioFiscal>" +
          "<codPostal>1043</codPostal>" +
          "<descripcionProvincia>CIUDAD AUTONOMA BUENOS AIRES</descripcionProvincia>" +
          "<direccion>AV DE MAYO 1234</direccion>" +
          "<idProvincia>0</idProvincia>" +
          "</domicilioFiscal>" +
          "<estadoClave>ACTIVO</estadoClave>" +
          "<idPersona>20123456786</idPersona>" +
          "<tipoPersona>FISICA</tipoPersona>" +
          "</datosGenerales>" +
          "<datosMonotributo><categoriaMonotributo><descripcionCategoria>A</descripcionCategoria></categoriaMonotributo></datosMonotributo>",
      ),
    );

    await expect(client.getPersona(20_123_456_786)).resolves.toEqual({
      found: true,
      razonSocial: "PEREZ JUAN",
      address: "AV DE MAYO 1234, CABA",
      ivaCondition: "monotributo",
      estadoClave: "ACTIVO",
    });
  });

  it("parses a juridical person with active IVA as responsable inscripto", async () => {
    const client = createClient(
      personaResponse(
        "<datosGenerales>" +
          "<razonSocial>ACME SA</razonSocial>" +
          "<domicilioFiscal>" +
          "<descripcionProvincia>SANTA FE</descripcionProvincia>" +
          "<direccion>CALLE FALSA 123</direccion>" +
          "<idProvincia>21</idProvincia>" +
          "<localidad>ROSARIO</localidad>" +
          "</domicilioFiscal>" +
          "<estadoClave>ACTIVO</estadoClave>" +
          "<idPersona>30000000007</idPersona>" +
          "<tipoPersona>JURIDICA</tipoPersona>" +
          "</datosGenerales>" +
          "<datosRegimenGeneral>" +
          "<impuesto><idImpuesto>10</idImpuesto><descripcionImpuesto>GANANCIAS</descripcionImpuesto><estadoImpuesto>BAJA DE OFICIO</estadoImpuesto></impuesto>" +
          // The service returns the SUPA state code "AC", not "ACTIVO".
          "<impuesto><idImpuesto>30</idImpuesto><descripcionImpuesto>IVA</descripcionImpuesto><estadoImpuesto>AC</estadoImpuesto></impuesto>" +
          "</datosRegimenGeneral>",
      ),
    );

    await expect(client.getPersona(30_000_000_007)).resolves.toEqual({
      found: true,
      razonSocial: "ACME SA",
      address: "CALLE FALSA 123, ROSARIO",
      ivaCondition: "responsable_inscripto",
      estadoClave: "ACTIVO",
    });
  });

  it("collects caracterizaciones and regímenes (retention-regime probe)", async () => {
    const client = createClient(
      personaResponse(
        "<datosGenerales>" +
          "<razonSocial>ACME SA</razonSocial>" +
          "<estadoClave>ACTIVO</estadoClave>" +
          "<caracterizacion>" +
          "<idCaracterizacion>103</idCaracterizacion>" +
          "<descripcionCaracterizacion>EMISOR A CON LEYENDA</descripcionCaracterizacion>" +
          "<periodo>202605</periodo>" +
          "</caracterizacion>" +
          "</datosGenerales>" +
          "<datosRegimenGeneral>" +
          "<impuesto><idImpuesto>30</idImpuesto><descripcionImpuesto>IVA</descripcionImpuesto><estadoImpuesto>AC</estadoImpuesto></impuesto>" +
          "<regimen>" +
          "<idRegimen>848</idRegimen>" +
          "<descripcionRegimen>RETENCION IVA RG 5477</descripcionRegimen>" +
          "<idImpuesto>30</idImpuesto>" +
          "<tipoRegimen>1</tipoRegimen>" +
          "<periodo>202605</periodo>" +
          "</regimen>" +
          "</datosRegimenGeneral>",
      ),
    );

    await expect(client.getPersona(30_000_000_007)).resolves.toEqual({
      found: true,
      razonSocial: "ACME SA",
      ivaCondition: "responsable_inscripto",
      estadoClave: "ACTIVO",
      caracterizaciones: [
        { id: 103, descripcion: "EMISOR A CON LEYENDA", periodo: "202605" },
      ],
      regimenes: [
        {
          id: 848,
          descripcion: "RETENCION IVA RG 5477",
          idImpuesto: 30,
          tipoRegimen: "1",
          periodo: "202605",
        },
      ],
    });
  });

  it("leaves ivaCondition unset when IVA is not active in the régimen general", async () => {
    const client = createClient(
      personaResponse(
        "<datosGenerales><razonSocial>ACME SA</razonSocial><estadoClave>ACTIVO</estadoClave></datosGenerales>" +
          "<datosRegimenGeneral>" +
          "<impuesto><idImpuesto>30</idImpuesto><descripcionImpuesto>IVA</descripcionImpuesto><estadoImpuesto>BAJA PROVISORIA</estadoImpuesto></impuesto>" +
          "</datosRegimenGeneral>",
      ),
    );

    const result = await client.getPersona(30_000_000_007);

    expect(result.found).toBe(true);
    expect(result.ivaCondition).toBeUndefined();
  });

  it("reports errorConstancia as a not-found result", async () => {
    const client = createClient(
      personaResponse(
        "<errorConstancia>" +
          "<error>No existe persona con ese Id</error>" +
          "<idPersona>20111111112</idPersona>" +
          "</errorConstancia>",
      ),
    );

    await expect(client.getPersona(20_111_111_112)).resolves.toEqual({
      found: false,
      error: "No existe persona con ese Id",
    });
  });

  it("rejects invalid CUITs before hitting the network", async () => {
    const fetchMock = fetchReturning("unused");

    await expect(createClient("unused", fetchMock).getPersona("20-12345678-0")).rejects.toThrow(
      "invalid check digit",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
