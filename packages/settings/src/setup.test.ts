import { beforeAll, describe, expect, it, vi } from "vitest";
import forge from "node-forge";
import { ARCA_ENDPOINTS, PadronClient, WsfeClient, type ArcaCredentials } from "@arca-sdk/core";
import { activePoints, lookupIssuer, lookupSchema, validateCredentialsForSave } from "./server";
import { reviewFields, selectPoint, type Settings } from "./model";

const draft = { cuit: "30-22222222-9", environment: "production" as const };
const saved: ArcaCredentials = {
  cuit: 30_222_222_229,
  environment: "homologacion",
  certificatePem: "saved certificate",
  privateKeyPem: "saved key",
  privateKeyPassphrase: "old password",
};
const auth = { token: "token", sign: "sign" };
const point = (Nro: number) => ({ Nro, EmisionTipo: "CAE", Bloqueado: "N" });

function clients(credentials: ArcaCredentials, wsfeBody = "<ResultGet/>") {
  const { cuit, environment } = credentials;
  const endpoints = ARCA_ENDPOINTS[environment];
  const response = (xml: string) => new Response(`<Envelope><Body>${xml}</Body></Envelope>`);
  return {
    padron: new PadronClient({
      cuit,
      auth,
      endpoint: endpoints.padron,
      fetch: async () =>
        response(
          "<personaReturn><datosGenerales><razonSocial>Negocio</razonSocial></datosGenerales>" +
            "<datosMonotributo/></personaReturn>",
        ),
    }),
    wsfe: new WsfeClient({
      cuit,
      auth,
      endpoint: endpoints.wsfe,
      fetch: async () =>
        response(`<FEParamGetPtosVentaResult>${wsfeBody}</FEParamGetPtosVentaResult>`),
    }),
  };
}

describe("ARCA credentials and preview", () => {
  let certificatePem: string;
  let privateKeyPem: string;
  let encryptedKey: string;
  beforeAll(() => {
    const pair = forge.pki.rsa.generateKeyPair({ bits: 1024, workers: 0 });
    const cert = forge.pki.createCertificate();
    cert.publicKey = pair.publicKey;
    cert.setSubject([{ name: "commonName", value: "test" }]);
    cert.setIssuer(cert.subject.attributes);
    cert.sign(pair.privateKey, forge.md.sha256.create());
    certificatePem = forge.pki.certificateToPem(cert);
    privateKeyPem = forge.pki.privateKeyToPem(pair.privateKey);
    encryptedKey = forge.pki.encryptRsaPrivateKey(pair.privateKey, "test");
  });

  it("accepts a complete manual setup locally without loading a saved configuration", async () => {
    const load = vi.fn(async () => saved);
    await validateCredentialsForSave(
      {
        ...draft,
        cuit: saved.cuit,
        certificatePem,
        privateKeyPem: encryptedKey,
        privateKeyPassphrase: "test",
      },
      load,
    );
    expect(load).not.toHaveBeenCalled();
  });

  it("checks each manual replacement against the stored half and passphrase", async () => {
    const load = async () => ({
      ...saved,
      certificatePem,
      privateKeyPem: encryptedKey,
      privateKeyPassphrase: "test",
    });
    await validateCredentialsForSave({ ...draft, certificatePem }, load);
    await validateCredentialsForSave({ ...draft, privateKeyPem }, load);
    await expect(
      validateCredentialsForSave({ ...draft, privateKeyPassphrase: "wrong" }, load),
    ).rejects.toThrow("contraseña");
    const other = forge.pki.rsa.generateKeyPair({ bits: 1024, workers: 0 });
    await expect(
      validateCredentialsForSave(
        {
          ...draft,
          privateKeyPem: forge.pki.privateKeyToPem(other.privateKey),
        },
        load,
      ),
    ).rejects.toThrow("no corresponde al certificado");
  });

  it("rejects truncated PEMs even when the other credential is valid", async () => {
    const load = async () => ({
      ...saved,
      certificatePem,
      privateKeyPem,
      privateKeyPassphrase: undefined,
    });
    await expect(
      validateCredentialsForSave({ ...draft, certificatePem: "-----BEGIN CERTIFICATE-----" }, load),
    ).rejects.toThrow("formato PEM");
    await expect(
      validateCredentialsForSave({ ...draft, privateKeyPem: "-----BEGIN PRIVATE KEY-----" }, load),
    ).rejects.toThrow("formato PEM");
  });

  it("uses the unsaved credentials and selected environment, returning only the two lookup results", async () => {
    const load = vi.fn(async () => saved);
    const create = vi.fn((credentials: ArcaCredentials) =>
      clients(
        credentials,
        "<ResultGet><PtoVenta><Nro>4</Nro><Bloqueado>N</Bloqueado>" +
          "<EmisionTipo>CAE</EmisionTipo></PtoVenta></ResultGet>",
      ),
    );
    const input = lookupSchema.parse({
      ...draft,
      certificatePem,
      privateKeyPem: encryptedKey,
      privateKeyPassphrase: "test",
    });
    const result = await lookupIssuer(input, load, create);
    expect(load).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith({ ...input, cuit: 30_222_222_229 });
    expect(result).toEqual({
      persona: { found: true, razonSocial: "Negocio", ivaCondition: "monotributo" },
      points: [4],
    });
  });

  it("only queries points of sale when Padrón was not approved", async () => {
    const pair = clients(saved);
    const lookup = vi.spyOn(pair.padron, "getPersonaEffect");
    const input = lookupSchema.parse({ ...draft, skipPadron: true, deferPadron: true });
    expect(
      await lookupIssuer(
        input,
        async () => saved,
        () => pair,
      ),
    ).toEqual({ points: [] });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("returns WSFE immediately and streams a slow Padrón result in the same lookup", async () => {
    let complete!: (response: Response) => void;
    const waiting = new Promise<Response>((resolve) => {
      complete = resolve;
    });
    const fetch = vi.fn(async () => waiting);
    const result = await lookupIssuer(
      lookupSchema.parse({ ...draft, deferPadron: true }),
      async () => saved,
      (c) => ({
        ...clients(
          c,
          "<ResultGet><PtoVenta><Nro>7</Nro><EmisionTipo>CAE</EmisionTipo><Bloqueado>N</Bloqueado></PtoVenta></ResultGet>",
        ),
        padron: new PadronClient({
          cuit: c.cuit,
          auth,
          endpoint: ARCA_ENDPOINTS.production.padron,
          fetch,
        }),
      }),
    );
    expect(result.points).toEqual([7]);
    expect(result.persona).toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
    complete(
      new Response(
        "<Envelope><Body><personaReturn><datosGenerales><razonSocial>Almacén</razonSocial></datosGenerales></personaReturn></Body></Envelope>",
      ),
    );
    await expect(result.pendingPadron).resolves.toMatchObject({
      persona: { razonSocial: "Almacén" },
    });
  });

  it("recognizes a production CAE label with a tax regime and excludes CAEA", async () => {
    const result = await lookupIssuer(
      { ...draft, skipPadron: true },
      async () => saved,
      (c) =>
        clients(
          c,
          "<ResultGet>" +
            "<PtoVenta><Nro>8</Nro><EmisionTipo>CAE - Monotributo</EmisionTipo><Bloqueado>N</Bloqueado><FchBaja>NULL</FchBaja></PtoVenta>" +
            "<PtoVenta><Nro>9</Nro><EmisionTipo>CAEA - Monotributo</EmisionTipo><Bloqueado>N</Bloqueado><FchBaja>NULL</FchBaja></PtoVenta>" +
            "</ResultGet>",
        ),
    );
    expect(result).toEqual({ points: [8] });
  });

  it("keeps saved credentials for refresh, but uses the draft CUIT and environment for both clients", async () => {
    const create = vi.fn(clients);
    const result = await lookupIssuer(
      { ...draft, cuit: "20-12345678-6" },
      async () => saved,
      create,
    );
    expect(create).toHaveBeenCalledWith({
      ...saved,
      cuit: 20_123_456_786,
      environment: "production",
    });
    expect(result.points).toEqual([]);
  });

  it("does not reuse the old password when only the private key is replaced", async () => {
    const create = vi.fn(clients);
    await lookupIssuer(
      { ...draft, privateKeyPem },
      async () => ({ ...saved, certificatePem }),
      create,
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ certificatePem, privateKeyPem, privateKeyPassphrase: undefined }),
    );
  });

  it("rejects invalid CUITs and wrong passphrases before accessing any ticket or service", async () => {
    const load = vi.fn(async () => saved);
    const create = vi.fn(clients);
    await expect(lookupIssuer({ ...draft, cuit: "20-12345678-0" }, load, create)).rejects.toThrow(
      "CUIT",
    );
    await expect(
      lookupIssuer(
        {
          ...draft,
          certificatePem,
          privateKeyPem: encryptedKey,
          privateKeyPassphrase: "incorrect",
        },
        load,
        create,
      ),
    ).rejects.toThrow("contraseña");
    expect(create).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it("allows manual test points on 602 without hiding other errors or changing production", async () => {
    const empty =
      "<Err><Code>602</Code><Msg>Sin Resultados: - Metodo FEParamGetPtosVenta</Msg></Err>";
    const lookup = (extra: string, environment: ArcaCredentials["environment"]) =>
      lookupIssuer(
        { ...draft, environment, skipPadron: true },
        async () => saved,
        (c) => clients(c, `<Errors>${empty}${extra}</Errors>`),
      );
    const test = await lookup("", "homologacion");
    expect(test).toEqual({ manualTestPoint: true });
    expect(selectPoint(test.points, "00001")).toBe("00001");
    expect(await lookup("", "production")).toEqual({ points: [] });
    const mixed = await lookup("<Err><Code>10000</Code><Msg>Denied</Msg></Err>", "homologacion");
    expect(mixed.points).toBeUndefined();
    expect(mixed.manualTestPoint).toBeUndefined();
    expect(mixed.pointsError).toContain("ARCA rechazó");
  });

  it("distinguishes an absent test catalog from a catalog of ineligible points", async () => {
    const lookup = (rows: string) =>
      lookupIssuer(
        { ...draft, environment: "homologacion", skipPadron: true },
        async () => saved,
        (c) => clients(c, `<ResultGet>${rows}</ResultGet>`),
      );
    expect(await lookup("")).toEqual({ manualTestPoint: true });
    const blocked =
      "<PtoVenta><Nro>1</Nro><Bloqueado>S</Bloqueado><EmisionTipo>CAE</EmisionTipo></PtoVenta>";
    expect(await lookup(blocked)).toEqual({ points: [] });
  });

  it("keeps manual test entry usable when Padrón returns an HTML error and WSFE returns 602", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await lookupIssuer(
        { ...draft, environment: "homologacion", deferPadron: true },
        async () => saved,
        (c) => ({
          ...clients(c, "<Errors><Err><Code>602</Code></Err></Errors>"),
          padron: new PadronClient({
            cuit: c.cuit,
            auth,
            endpoint: ARCA_ENDPOINTS.homologacion.padron,
            fetch: async () => new Response("<html>private diagnostic</html>", { status: 500 }),
          }),
        }),
      );
      const registry = await result.pendingPadron;
      expect(registry?.padronError).toBeTruthy();
      expect(result.manualTestPoint).toBe(true);
      expect(result.points).toBeUndefined();
      expect(JSON.stringify([result, registry, log.mock.calls])).not.toContain(
        "private diagnostic",
      );
    } finally {
      log.mockRestore();
    }
  });

  it("distinguishes a WSFE refusal from an empty list and keeps the padrón result", async () => {
    const result = await lookupIssuer(
      draft,
      async () => saved,
      (c) => clients(c, "<Errors><Err><Code>10000</Code><Msg>Denied</Msg></Err></Errors>"),
    );
    expect(result.points).toBeUndefined();
    expect(result.pointsError).toContain("ARCA rechazó");
    expect(result.persona?.razonSocial).toBe("Negocio");
  });

  it("keeps the padrón result when WSFE is unreachable", async () => {
    const result = await lookupIssuer(
      draft,
      async () => saved,
      (c) => ({
        ...clients(c),
        wsfe: new WsfeClient({
          cuit: c.cuit,
          auth,
          endpoint: ARCA_ENDPOINTS.production.wsfe,
          fetch: async () => {
            throw new Error("network down");
          },
        }),
      }),
    );
    expect(result.pointsError).toContain("ARCA no responde");
    expect(result.points).toBeUndefined();
    expect(result.persona?.ivaCondition).toBe("monotributo");
  });
});

describe("point of sale selection", () => {
  it("offers only unique active, unblocked CAE points in numeric order", () => {
    expect(
      activePoints([
        point(12),
        point(2),
        point(2),
        point(0),
        point(-1),
        point(100_000),
        point(1.5),
        { ...point(6), Bloqueado: "S" },
        { ...point(7), EmisionTipo: "CAEA" },
        { ...point(8), FchBaja: "20240101" },
        { Nro: 9 },
        { ...point(4), FchBaja: "" },
        { ...point(5), FchBaja: "NULL" },
      ]),
    ).toEqual([2, 4, 5, 12]);
  });

  it("autoselects a sole option and otherwise requires a valid choice", () => {
    expect(selectPoint([5], "")).toBe("5");
    expect(selectPoint([5, 12], "")).toBe("");
    expect(selectPoint([5, 12], "12")).toBe("12");
    expect(selectPoint([5, 12], "1")).toBe("");
    expect(selectPoint([], "12")).toBe("");
    expect(selectPoint(undefined, "12")).toBe("12");
  });

  it("never defaults a new issuer to Monotributo or point 1, or reuses another environment's point", () => {
    const initial: Settings = {
      ...saved,
      configured: true,
      hasCertificate: true,
      hasPrivateKey: true,
      pointOfSale: 3,
      issuerIvaCondition: "monotributo",
      businessName: "Anterior",
    };
    expect(reviewFields({ configured: false }, draft)).toMatchObject({
      pointOfSale: "",
      issuerIvaCondition: "",
    });
    expect(reviewFields(initial, draft)).toMatchObject({
      pointOfSale: "",
      businessName: "Anterior",
    });
    expect(reviewFields(initial, { ...draft, cuit: "20123456786" })).toMatchObject({
      pointOfSale: "",
      issuerIvaCondition: "",
      businessName: "",
    });
    expect(
      reviewFields(initial, draft, {
        persona: {
          found: true,
          razonSocial: "Actual",
          address: "Av. 123",
          ivaCondition: "responsable_inscripto",
        },
        points: [12],
      }),
    ).toMatchObject({
      pointOfSale: "12",
      businessName: "Actual",
      businessAddress: "Av. 123",
      issuerIvaCondition: "responsable_inscripto",
    });
  });
});
