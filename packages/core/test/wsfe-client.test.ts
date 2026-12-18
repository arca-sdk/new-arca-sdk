import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vitest";
import { ArcaAuthError, ArcaConfigurationError, WsfeClient, createArcaClient } from "../src";
import type { FECAEDetRequest, FECAESolicitarResponse } from "../src";

function soapEnvelope(inner: string): string {
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">' +
    `<soap:Body>${inner}</soap:Body>` +
    "</soap:Envelope>"
  );
}

function fetchReturning(body: string): typeof fetch {
  return vi.fn(async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
}

describe("createArcaClient", () => {
  it("creates a WSFE client for the selected environment", () => {
    const client = createArcaClient({
      environment: "homologacion",
      cuit: 20_123_456_786,
      auth: { token: "token", sign: "sign" },
    });

    expect(client.wsfe).toBeInstanceOf(WsfeClient);
  });

  it("rejects invalid CUITs", () => {
    expect(() =>
      createArcaClient({
        environment: "homologacion",
        cuit: 20_123_456_780,
        auth: { token: "token", sign: "sign" },
      }),
    ).toThrow(ArcaConfigurationError);
  });

  it("rejects unknown environments", () => {
    expect(() =>
      createArcaClient({
        environment: "staging" as never,
        cuit: 20_123_456_786,
        auth: { token: "token", sign: "sign" },
      }),
    ).toThrow(ArcaConfigurationError);
  });
});

const detail: FECAEDetRequest = {
  Concepto: 1, DocTipo: 99, DocNro: 0, CbteDesde: 43, CbteHasta: 43, CbteFch: "20260814",
  ImpTotal: 121, ImpTotConc: 0, ImpNeto: 100, ImpOpEx: 0, ImpTrib: 0, ImpIVA: 21,
  MonId: "PES", MonCotiz: 1, CondicionIVAReceptorId: 5,
};

const caeRequest = {
  FeCAEReq: {
    FeCabReq: { CantReg: 1, PtoVta: 3, CbteTipo: 6 },
    FeDetReq: { FECAEDetRequest: [{ ...detail, Iva: { AlicIva: [{ Id: 5, BaseImp: 100, Importe: 21 }] } }] },
  },
};

describe("WsfeClient", () => {
  it("injects Auth from the auth provider into authenticated calls", async () => {
    const response = soapEnvelope(
      '<FECompUltimoAutorizadoResponse xmlns="http://ar.gov.afip.dif.FEV1/">' +
        "<FECompUltimoAutorizadoResult>" +
        "<PtoVta>3</PtoVta><CbteTipo>11</CbteTipo><CbteNro>42</CbteNro>" +
        "</FECompUltimoAutorizadoResult>" +
        "</FECompUltimoAutorizadoResponse>",
    );
    const fetchMock = fetchReturning(response);
    const authProvider = vi.fn(async () => ({ token: "tok", sign: "sig" }));
    const client = createArcaClient({
      environment: "homologacion",
      cuit: "20-12345678-6",
      auth: authProvider,
      fetch: fetchMock,
    });

    const result = await client.wsfe.FECompUltimoAutorizado({ CbteTipo: 11, PtoVta: 3 });

    expect(result).toEqual({ PtoVta: 3, CbteTipo: 11, CbteNro: 42 });
    expect(result.CbteNro).toBeTypeOf("number");
    expect(authProvider).toHaveBeenCalledTimes(1);

    const [url, init] = vi.mocked(fetchMock).mock.calls[0] ?? [];
    const requestXml = String(init?.body ?? "");

    expect(url).toBe("https://wswhomo.afip.gov.ar/wsfev1/service.asmx");
    expect(requestXml).toContain(
      "<Auth><Token>tok</Token><Sign>sig</Sign><Cuit>20123456786</Cuit></Auth>",
    );
    expect(requestXml).toContain("<PtoVta>3</PtoVta><CbteTipo>11</CbteTipo>");
  });

  it("FEDummy performs no auth", async () => {
    const response = soapEnvelope(
      '<FEDummyResponse xmlns="http://ar.gov.afip.dif.FEV1/">' +
        "<FEDummyResult><AppServer>OK</AppServer><DbServer>OK</DbServer><AuthServer>OK</AuthServer></FEDummyResult>" +
        "</FEDummyResponse>",
    );
    const authProvider = vi.fn(async () => ({ token: "tok", sign: "sig" }));
    const fetchMock = fetchReturning(response);
    const client = createArcaClient({
      environment: "homologacion",
      cuit: 20_123_456_786,
      auth: authProvider,
      fetch: fetchMock,
    });

    const result = await client.wsfe.FEDummy();

    expect(result).toEqual({ AppServer: "OK", DbServer: "OK", AuthServer: "OK" });
    expect(authProvider).not.toHaveBeenCalled();

    const [, init] = vi.mocked(fetchMock).mock.calls[0] ?? [];

    expect(String(init?.body ?? "")).not.toContain("<Auth>");
  });

  it("decodes a FECAESolicitar happy path with array and numeric coercion", async () => {
    const response = soapEnvelope(
      '<FECAESolicitarResponse xmlns="http://ar.gov.afip.dif.FEV1/">' +
        "<FECAESolicitarResult>" +
        "<FeCabResp>" +
        "<Cuit>20123456786</Cuit><PtoVta>3</PtoVta><CbteTipo>6</CbteTipo>" +
        "<FchProceso>20260814101530</FchProceso><CantReg>1</CantReg><Resultado>A</Resultado><Reproceso>N</Reproceso>" +
        "</FeCabResp>" +
        "<FeDetResp>" +
        "<FECAEDetResponse>" +
        "<Concepto>1</Concepto><DocTipo>99</DocTipo><DocNro>0</DocNro>" +
        "<CbteDesde>43</CbteDesde><CbteHasta>43</CbteHasta><CbteFch>20260814</CbteFch>" +
        "<Resultado>A</Resultado>" +
        "<Observaciones><Obs><Code>10217</Code><Msg>observacion</Msg></Obs></Observaciones>" +
        "<CAE>70000000000002</CAE><CAEFchVto>20260824</CAEFchVto>" +
        "</FECAEDetResponse>" +
        "</FeDetResp>" +
        "<Events><Evt><Code>1</Code><Msg>evento</Msg></Evt></Events>" +
        "</FECAESolicitarResult>" +
        "</FECAESolicitarResponse>",
    );
    const client = createArcaClient({
      environment: "homologacion",
      cuit: 20_123_456_786,
      auth: { token: "tok", sign: "sig" },
      fetch: fetchReturning(response),
    });

    const result: FECAESolicitarResponse = await client.wsfe.FECAESolicitar(caeRequest);

    expect(result.FeCabResp).toEqual({
      Cuit: 20_123_456_786,
      PtoVta: 3,
      CbteTipo: 6,
      FchProceso: "20260814101530",
      CantReg: 1,
      Resultado: "A",
      Reproceso: "N",
    });

    const detail = result.FeDetResp?.FECAEDetResponse?.[0];

    expect(result.FeDetResp?.FECAEDetResponse).toHaveLength(1);
    expect(detail?.CAE).toBe("70000000000002");
    expect(detail?.CAEFchVto).toBe("20260824");
    expect(detail?.CbteFch).toBe("20260814");
    expect(detail?.CbteDesde).toBe(43);
    expect(detail?.Observaciones?.Obs).toEqual([{ Code: 10_217, Msg: "observacion" }]);
    expect(result.Events?.Evt).toEqual([{ Code: 1, Msg: "evento" }]);
  });

  it("returns business errors in the typed response without throwing", async () => {
    const response = soapEnvelope(
      '<FECAESolicitarResponse xmlns="http://ar.gov.afip.dif.FEV1/">' +
        "<FECAESolicitarResult>" +
        "<Errors>" +
        "<Err><Code>10016</Code><Msg>Campo CbteDesde invalido</Msg></Err>" +
        "<Err><Code>10018</Code><Msg>Otro error</Msg></Err>" +
        "</Errors>" +
        "</FECAESolicitarResult>" +
        "</FECAESolicitarResponse>",
    );
    const client = createArcaClient({
      environment: "homologacion",
      cuit: 20_123_456_786,
      auth: { token: "tok", sign: "sig" },
      fetch: fetchReturning(response),
    });

    const result = await client.wsfe.FECAESolicitar(caeRequest);

    expect(result.Errors?.Err).toEqual([
      { Code: 10_016, Msg: "Campo CbteDesde invalido" },
      { Code: 10_018, Msg: "Otro error" },
    ]);
  });

  it("orders nested voucher fields by the WSDL without reordering items or mutating input", async () => {
    const { wsfe } = createArcaClient({
      environment: "homologacion", cuit: 20_123_456_786, auth: { token: "t", sign: "s" },
      fetch: fetchReturning(soapEnvelope("<FECAESolicitarResult/>")),
    });
    const credit = {
      Iva: { AlicIva: [{ Importe: 21, Id: 5, BaseImp: 100 }] },
      CbtesAsoc: { CbteAsoc: [{ Nro: 9, PtoVta: 3, Tipo: 6 }, { Nro: 4, Tipo: 6, PtoVta: 3 }] },
      ...detail,
    };
    await wsfe.requestCAE({
      FeCAEReq: {
        FeDetReq: { FECAEDetRequest: [credit] },
        FeCabReq: { CbteTipo: 8, CantReg: 1, PtoVta: 3 },
      },
    });
    expect(wsfe.lastRequestXml).toContain(
      "<FeCabReq><CantReg>1</CantReg><PtoVta>3</PtoVta><CbteTipo>8</CbteTipo></FeCabReq><FeDetReq>",
    );
    expect(wsfe.lastRequestXml).toContain(
      "<MonId>PES</MonId><MonCotiz>1</MonCotiz><CondicionIVAReceptorId>5</CondicionIVAReceptorId>" +
      "<CbtesAsoc><CbteAsoc><Tipo>6</Tipo><PtoVta>3</PtoVta><Nro>9</Nro></CbteAsoc>" +
      "<CbteAsoc><Tipo>6</Tipo><PtoVta>3</PtoVta><Nro>4</Nro></CbteAsoc></CbtesAsoc>" +
      "<Iva><AlicIva><Id>5</Id><BaseImp>100</BaseImp><Importe>21</Importe></AlicIva></Iva>",
    );
    expect(Object.keys(credit)[0]).toBe("Iva");
  });

  it("rejects a missing or malformed IVA condition anywhere in a batch before authentication", async () => {
    const auth = vi.fn(async () => ({ token: "t", sign: "s" }));
    const { wsfe } = createArcaClient({
      environment: "homologacion", cuit: 20_123_456_786, auth, fetch: fetchReturning("unused"),
    });
    await expect(wsfe.FECAESolicitar({
      FeCAEReq: { FeDetReq: { FECAEDetRequest: [] } },
    })).rejects.toBeInstanceOf(ArcaConfigurationError);
    for (const id of [undefined, null, 0, -1, 1.5, "5", 100]) {
      const invalid = { ...detail, CondicionIVAReceptorId: id as number };
      await expect(wsfe.FECAESolicitar({
        FeCAEReq: { FeDetReq: { FECAEDetRequest: [detail, invalid] } },
      })).rejects.toThrow(/detail 2.*CondicionIVAReceptorId/);
      await expect(wsfe.FECAEARegInformativo({
        FeCAEARegInfReq: { FeDetReq: { FECAEADetRequest: [{ ...invalid, CbteFchHsGen: "20261218123456" }] } },
      })).rejects.toThrow(/CondicionIVAReceptorId/);
    }
    expect(auth).not.toHaveBeenCalled();
  });

  it("validates CAEA generation timestamps in the lazy Effect and orders the extension after its base", async () => {
    const auth = vi.fn(async () => ({ token: "t", sign: "s" }));
    const { wsfe } = createArcaClient({
      environment: "homologacion", cuit: 20_123_456_786, auth,
      fetch: fetchReturning(soapEnvelope("<FECAEARegInformativoResult/>")),
    });
    const report = (timestamp: string) => wsfe.execute("FECAEARegInformativo", {
      FeCAEARegInfReq: {
        FeCabReq: { PtoVta: 3, CbteTipo: 6, CantReg: 1 },
        FeDetReq: { FECAEADetRequest: [{ CbteFchHsGen: timestamp, CAEA: "12345678901234", ...detail }] },
      },
    });
    for (const invalid of [undefined, "", "20260229000000", "20260814240000", "20260814120060", "202608141200"]) {
      const error = await Effect.runPromise(Effect.flip(report(invalid as string)));
      expect(error).toBeInstanceOf(ArcaConfigurationError);
      expect(error.message).toContain("CbteFchHsGen");
    }
    expect(auth).not.toHaveBeenCalled();
    await Effect.runPromise(report("20240229235959"));
    expect(wsfe.lastRequestXml).toContain(
      "<CondicionIVAReceptorId>5</CondicionIVAReceptorId><CAEA>12345678901234</CAEA>" +
      "<CbteFchHsGen>20240229235959</CbteFchHsGen></FECAEADetRequest>",
    );
  });

  it("decodes FEParamGet* list responses into arrays", async () => {
    const response = soapEnvelope(
      '<FEParamGetTiposCbteResponse xmlns="http://ar.gov.afip.dif.FEV1/">' +
        "<FEParamGetTiposCbteResult>" +
        "<ResultGet>" +
        "<CbteTipo><Id>1</Id><Desc>Factura A</Desc><FchDesde>20100917</FchDesde><FchHasta>NULL</FchHasta></CbteTipo>" +
        "<CbteTipo><Id>11</Id><Desc>Factura C</Desc><FchDesde>20110330</FchDesde><FchHasta>NULL</FchHasta></CbteTipo>" +
        "</ResultGet>" +
        "</FEParamGetTiposCbteResult>" +
        "</FEParamGetTiposCbteResponse>",
    );
    const client = createArcaClient({
      environment: "homologacion",
      cuit: 20_123_456_786,
      auth: { token: "tok", sign: "sig" },
      fetch: fetchReturning(response),
    });

    const result = await client.wsfe.FEParamGetTiposCbte();

    expect(result.ResultGet?.CbteTipo).toEqual([
      { Id: 1, Desc: "Factura A", FchDesde: "20100917", FchHasta: "NULL" },
      { Id: 11, Desc: "Factura C", FchDesde: "20110330", FchHasta: "NULL" },
    ]);
  });

  it("exposes convenience aliases", async () => {
    const response = soapEnvelope(
      '<FECompUltimoAutorizadoResponse xmlns="http://ar.gov.afip.dif.FEV1/">' +
        "<FECompUltimoAutorizadoResult><PtoVta>1</PtoVta><CbteTipo>6</CbteTipo><CbteNro>7</CbteNro></FECompUltimoAutorizadoResult>" +
        "</FECompUltimoAutorizadoResponse>",
    );
    const client = createArcaClient({
      environment: "homologacion",
      cuit: 20_123_456_786,
      auth: { token: "tok", sign: "sig" },
      fetch: fetchReturning(response),
    });

    const result = await client.wsfe.getLastVoucher({ PtoVta: 1, CbteTipo: 6 });

    expect(result.CbteNro).toBe(7);
  });

  it("preserves custom provider errors through the Promise API", async () => {
    const failure = new Error("custom failure");
    const fetch = vi.fn<typeof globalThis.fetch>();
    const { wsfe } = createArcaClient({
      environment: "homologacion", cuit: 20_123_456_786,
      auth: async () => { throw failure; }, fetch,
    });
    await expect(wsfe.FECompTotXRequest()).rejects.toBe(failure);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects auth providers that return empty tickets", async () => {
    const client = createArcaClient({
      environment: "homologacion",
      cuit: 20_123_456_786,
      auth: async () => ({ token: "", sign: "sig" }),
      fetch: fetchReturning("unused"),
    });

    await expect(client.wsfe.FECompUltimoAutorizado({ PtoVta: 1, CbteTipo: 6 })).rejects.toBeInstanceOf(
      ArcaAuthError,
    );
  });

  it("captures lastRequestXml and lastResponseXml for debugging", async () => {
    const response = soapEnvelope(
      '<FEDummyResponse xmlns="http://ar.gov.afip.dif.FEV1/"><FEDummyResult><AppServer>OK</AppServer></FEDummyResult></FEDummyResponse>',
    );
    const client = createArcaClient({
      environment: "homologacion",
      cuit: 20_123_456_786,
      auth: { token: "tok", sign: "sig" },
      fetch: fetchReturning(response),
    });

    await client.wsfe.FEDummy();

    expect(client.wsfe.lastRequestXml).toContain("<FEDummy");
    expect(client.wsfe.lastResponseXml).toBe(response);
  });
});

describe("WsfeClient.execute", () => {
  it("defers authentication and lets callers recover by error tag", async () => {
    const auth = vi.fn(async () => ({ token: "", sign: "sig" }));
    const fetch = vi.fn<typeof globalThis.fetch>();
    const { wsfe } = createArcaClient({ environment: "homologacion", cuit: 20_123_456_786, auth, fetch });
    const last = wsfe.execute("FECompUltimoAutorizado", { PtoVta: 1, CbteTipo: 6 });
    expect(auth).not.toHaveBeenCalled();
    const result = await Effect.runPromise(last.pipe(
      Effect.map((response) => response.CbteNro),
      Effect.catchTags({ ArcaAuthError: () => Effect.succeed("check credentials") }),
    ));
    expect(result).toBe("check credentials");
    expect(auth).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("propagates interruption to an outstanding HTTP request", async () => {
    const started = Deferred.makeUnsafe<AbortSignal>();
    const fetch = vi.fn<typeof globalThis.fetch>((_input, init) => {
      Effect.runSync(Deferred.succeed(started, init!.signal!));
      return new Promise<Response>(() => {});
    });
    const { wsfe } = createArcaClient({
      environment: "homologacion", cuit: 20_123_456_786, auth: { token: "t", sign: "s" }, fetch,
    });
    const controller = new AbortController();
    const request = Effect.runPromiseExit(wsfe.execute("FEDummy"), { signal: controller.signal });
    const signal = await Effect.runPromise(Deferred.await(started));
    controller.abort();
    expect((await request)._tag).toBe("Failure");
    expect(signal.aborted).toBe(true);
  });
});
