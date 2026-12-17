import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vitest";
import { SoapTransport } from "../src/soap/transport";
import { ArcaNetworkError, ArcaSoapFaultError, ArcaUnexpectedResponseError } from "../src";
import { elementLocalName } from "../src/xml";

const WSFE_NS = "http://ar.gov.afip.dif.FEV1/";

function createTransport(fetchMock: typeof fetch): SoapTransport {
  return new SoapTransport({
    endpoint: "https://example.test/wsfev1/service.asmx",
    namespace: WSFE_NS,
    soapAction: (operation) => `${WSFE_NS}${operation}`,
    fetch: fetchMock,
  });
}

function fetchReturning(body: string, status = 200): typeof fetch {
  return vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;
}

const okResponse = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <FECompUltimoAutorizadoResponse xmlns="http://ar.gov.afip.dif.FEV1/">
      <FECompUltimoAutorizadoResult>
        <PtoVta>1</PtoVta>
        <CbteNro>42</CbteNro>
      </FECompUltimoAutorizadoResult>
    </FECompUltimoAutorizadoResponse>
  </soap:Body>
</soap:Envelope>`;

describe("SoapTransport", () => {
  it("builds a SOAP 1.1 document/literal envelope and posts it", async () => {
    const fetchMock = fetchReturning(okResponse);
    const transport = createTransport(fetchMock);

    const result = await Effect.runPromise(transport.invoke(
      "FECompUltimoAutorizado",
      { Auth: { Token: "tok", Sign: "sig", Cuit: 20_123_456_786 }, PtoVta: 1, CbteTipo: 6 },
      "FECompUltimoAutorizadoResult",
    ));

    const [url, init] = vi.mocked(fetchMock).mock.calls[0] ?? [];
    const requestXml = String(init?.body ?? "");

    expect(url).toBe("https://example.test/wsfev1/service.asmx");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      "Content-Type": "text/xml; charset=utf-8",
      SOAPAction: '"http://ar.gov.afip.dif.FEV1/FECompUltimoAutorizado"',
    });
    expect(requestXml).toContain('<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"');
    expect(requestXml).toContain('<FECompUltimoAutorizado xmlns="http://ar.gov.afip.dif.FEV1/">');
    expect(requestXml).toContain("<Auth><Token>tok</Token><Sign>sig</Sign><Cuit>20123456786</Cuit></Auth>");
    expect(requestXml).toContain("<PtoVta>1</PtoVta><CbteTipo>6</CbteTipo>");
    expect(elementLocalName(result)).toBe("FECompUltimoAutorizadoResult");
    expect(transport.lastRequestXml).toBe(requestXml);
    expect(transport.lastResponseXml).toBe(okResponse);
  });

  it("serializes arrays as repeated elements and escapes text", async () => {
    const fetchMock = fetchReturning(okResponse);
    const transport = createTransport(fetchMock);

    await Effect.runPromise(transport.invoke(
      "FECompUltimoAutorizado",
      { Items: { Item: [{ Id: 1 }, { Id: 2 }] }, Note: 'a<b&"c"' },
      "FECompUltimoAutorizadoResult",
    ));

    const requestXml = transport.lastRequestXml ?? "";

    expect(requestXml).toContain("<Items><Item><Id>1</Id></Item><Item><Id>2</Id></Item></Items>");
    expect(requestXml).toContain("<Note>a&lt;b&amp;&quot;c&quot;</Note>");
  });

  it("skips undefined values and serializes null as xsi:nil", async () => {
    const fetchMock = fetchReturning(okResponse);
    const transport = createTransport(fetchMock);

    await Effect.runPromise(transport.invoke(
      "FECompUltimoAutorizado",
      { Present: 1, Missing: undefined, Nil: null },
      "FECompUltimoAutorizadoResult",
    ));

    const requestXml = transport.lastRequestXml ?? "";

    expect(requestXml).toContain("<Present>1</Present>");
    expect(requestXml).not.toContain("Missing");
    expect(requestXml).toContain('<Nil xsi:nil="true"></Nil>');
  });

  it("throws ArcaSoapFaultError for SOAP 1.1 faults", async () => {
    const faultResponse = `<?xml version="1.0" encoding="utf-8"?>
      <soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
        <soap:Body>
          <soap:Fault>
            <faultcode>soap:Client</faultcode>
            <faultstring>Validacion de token</faultstring>
          </soap:Fault>
        </soap:Body>
      </soap:Envelope>`;
    const transport = createTransport(fetchReturning(faultResponse, 500));

    const error = await Effect.runPromise(Effect.flip(transport.invoke("FEDummy", {}, "FEDummyResult")));

    expect(error).toBeInstanceOf(ArcaSoapFaultError);
    expect((error as ArcaSoapFaultError).faultCode).toBe("soap:Client");
    expect((error as ArcaSoapFaultError).faultString).toBe("Validacion de token");
  });

  it("throws ArcaSoapFaultError for SOAP 1.2 faults", async () => {
    const faultResponse = `<?xml version="1.0" encoding="utf-8"?>
      <env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope">
        <env:Body>
          <env:Fault>
            <env:Code><env:Value>env:Sender</env:Value></env:Code>
            <env:Reason><env:Text xml:lang="en">Bad request</env:Text></env:Reason>
          </env:Fault>
        </env:Body>
      </env:Envelope>`;
    const transport = createTransport(fetchReturning(faultResponse, 400));

    const error = await Effect.runPromise(Effect.flip(transport.invoke("FEDummy", {}, "FEDummyResult")));

    expect(error).toBeInstanceOf(ArcaSoapFaultError);
    expect((error as ArcaSoapFaultError).faultCode).toBe("env:Sender");
    expect((error as ArcaSoapFaultError).faultString).toBe("Bad request");
  });

  it("throws ArcaUnexpectedResponseError with a snippet for non-XML responses", async () => {
    const transport = createTransport(fetchReturning("<html>gateway timeout", 504));

    const error = await Effect.runPromise(Effect.flip(transport.invoke("FEDummy", {}, "FEDummyResult")));

    expect(error).toBeInstanceOf(ArcaUnexpectedResponseError);
    expect((error as ArcaUnexpectedResponseError).status).toBe(504);
    expect((error as ArcaUnexpectedResponseError).responseSnippet).toContain("gateway timeout");
  });

  it("throws ArcaUnexpectedResponseError when the result element is missing", async () => {
    const emptyResponse = `<?xml version="1.0" encoding="utf-8"?>
      <soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
        <soap:Body>
          <FEDummyResponse xmlns="http://ar.gov.afip.dif.FEV1/"></FEDummyResponse>
        </soap:Body>
      </soap:Envelope>`;
    const transport = createTransport(fetchReturning(emptyResponse));

    await expect(Effect.runPromise(transport.invoke("FEDummy", {}, "FEDummyResult"))).rejects.toBeInstanceOf(
      ArcaUnexpectedResponseError,
    );
  });

  it("throws ArcaUnexpectedResponseError for HTTP errors without a fault", async () => {
    const transport = createTransport(fetchReturning(okResponse, 500));

    const error = await Effect.runPromise(Effect.flip(transport.invoke("FECompUltimoAutorizado", {}, "FECompUltimoAutorizadoResult")));

    expect(error).toBeInstanceOf(ArcaUnexpectedResponseError);
    expect((error as ArcaUnexpectedResponseError).status).toBe(500);
  });

  it("wraps fetch failures in ArcaNetworkError with the root cause in the message", async () => {
    const dnsError = Object.assign(new Error("getaddrinfo ENOTFOUND example.test"), {
      code: "ENOTFOUND",
    });
    const fetchMock = vi.fn(async () => {
      throw new TypeError("fetch failed", { cause: dnsError });
    }) as unknown as typeof fetch;
    const transport = createTransport(fetchMock);

    const error = await Effect.runPromise(Effect.flip(transport.invoke("FEDummy", {}, "FEDummyResult")));

    expect(error).toBeInstanceOf(ArcaNetworkError);
    const networkError = error as ArcaNetworkError;
    expect(networkError.message).toContain("https://example.test/wsfev1/service.asmx");
    expect(networkError.message).toContain("fetch failed");
    expect(networkError.message).toContain("ENOTFOUND");
    expect(networkError.operation).toBe("FEDummy");
    expect(networkError.cause).toBeInstanceOf(TypeError);
  });
});
