import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import forge from "node-forge";
import { describe, expect, it, vi } from "vitest";
import {
  ArcaAuthError,
  computeCertificateFingerprint,
  createArcaClientPool,
  createFileWsaaTicketCache,
  createInMemoryWsaaTicketCache,
  createLoginTicketRequestXml,
  createWsaaAuthProvider,
  parseLoginTicketResponse,
  resolveArcaEndpoints,
  signCms,
  type CachedWsaaTicket,
  type WsaaTicketCache,
  type WsaaTicketCacheKey,
} from "../src";

function createTestCertificatePair(): { certificate: string; privateKey: string } {
  const keys = forge.pki.rsa.generateKeyPair({ bits: 1024, workers: 0 });
  const certificate = forge.pki.createCertificate();

  certificate.publicKey = keys.publicKey;
  certificate.serialNumber = "01";
  certificate.validity.notBefore = new Date("2026-01-01T00:00:00.000Z");
  certificate.validity.notAfter = new Date("2027-01-01T00:00:00.000Z");
  certificate.setSubject([{ name: "commonName", value: "arca-sdk-test" }]);
  certificate.setIssuer([{ name: "commonName", value: "arca-sdk-test" }]);
  certificate.sign(keys.privateKey, forge.md.sha256.create());

  return {
    certificate: forge.pki.certificateToPem(certificate),
    privateKey: forge.pki.privateKeyToPem(keys.privateKey),
  };
}

function loginTicketResponseXml(expirationTime: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<loginTicketResponse version="1.0">',
    "<header>",
    "<source>CN=wsaa</source>",
    "<destination>CN=test</destination>",
    "<uniqueId>123</uniqueId>",
    "<generationTime>2026-01-01T00:00:00.000Z</generationTime>",
    `<expirationTime>${expirationTime}</expirationTime>`,
    "</header>",
    "<credentials>",
    "<token>token-value</token>",
    "<sign>sign-value</sign>",
    "</credentials>",
    "</loginTicketResponse>",
  ].join("");
}

function loginCmsEnvelope(expirationTime: string): string {
  const escapedTicket = loginTicketResponseXml(expirationTime)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">' +
    "<soapenv:Body>" +
    '<loginCmsResponse xmlns="http://wsaa.view.sua.dvadac.desein.afip.gov">' +
    `<loginCmsReturn>${escapedTicket}</loginCmsReturn>` +
    "</loginCmsResponse>" +
    "</soapenv:Body>" +
    "</soapenv:Envelope>"
  );
}

const FUTURE_EXPIRATION = "2099-01-01T12:00:00.000Z";

describe("createLoginTicketRequestXml", () => {
  it("uses now-10min, now+12h and epoch seconds as uniqueId", () => {
    const xml = createLoginTicketRequestXml({
      service: "wsfe",
      now: new Date("2026-05-29T12:00:00.000Z"),
    });

    expect(xml).toContain('<loginTicketRequest version="1.0">');
    expect(xml).toContain(`<uniqueId>${Math.floor(Date.parse("2026-05-29T12:00:00.000Z") / 1000)}</uniqueId>`);
    expect(xml).toContain("<generationTime>2026-05-29T11:50:00.000Z</generationTime>");
    expect(xml).toContain("<expirationTime>2026-05-30T00:00:00.000Z</expirationTime>");
    expect(xml).toContain("<service>wsfe</service>");
  });

  it("escapes the service name", () => {
    const xml = createLoginTicketRequestXml({ service: "ws<fe>&" });

    expect(xml).toContain("<service>ws&lt;fe&gt;&amp;</service>");
  });
});

describe("signCms", () => {
  it("produces a base64 CMS payload that embeds the signed content", () => {
    const credentials = createTestCertificatePair();
    const content = "<loginTicketRequest>round-trip</loginTicketRequest>";
    const signed = signCms(content, credentials);

    expect(signed).toMatch(/^[A-Za-z0-9+/=]+$/);

    // Round-trip: parse the CMS back with forge and verify structure + embedded content.
    const derBytes = forge.util.decode64(signed);
    const asn1 = forge.asn1.fromDer(derBytes);
    const message = forge.pkcs7.messageFromAsn1(asn1) as forge.pkcs7.PkcsSignedData;

    expect(message.certificates).toHaveLength(1);
    expect(derBytes).toContain("round-trip");
  });

  it("rejects invalid PEM input", () => {
    expect(() => signCms("content", { certificate: "not-a-pem", privateKey: "nope" })).toThrow(ArcaAuthError);
    expect(() => signCms("content", { certificate: "", privateKey: "" })).toThrow(ArcaAuthError);
  });
});

describe("parseLoginTicketResponse", () => {
  it("extracts credentials and header dates with the DOM parser", () => {
    const ticket = parseLoginTicketResponse(loginTicketResponseXml(FUTURE_EXPIRATION));

    expect(ticket.token).toBe("token-value");
    expect(ticket.sign).toBe("sign-value");
    expect(ticket.generationTime.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(ticket.expirationTime.toISOString()).toBe(FUTURE_EXPIRATION);
  });

  it("rejects payloads without a loginTicketResponse document", () => {
    expect(() => parseLoginTicketResponse("<other />")).toThrow(ArcaAuthError);
  });
});

describe("computeCertificateFingerprint", () => {
  it("computes the sha256 hex of the PEM", () => {
    expect(computeCertificateFingerprint("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(computeCertificateFingerprint(Buffer.from("abc"))).toBe(computeCertificateFingerprint("abc"));
  });
});

describe("createWsaaAuthProvider", () => {
  it("logs in through WSAA and caches the ticket in memory", async () => {
    const credentials = createTestCertificatePair();
    const fetchMock = vi.fn(
      async () => new Response(loginCmsEnvelope(FUTURE_EXPIRATION), { status: 200 }),
    ) as unknown as typeof fetch;

    const provider = createWsaaAuthProvider({
      ...credentials,
      environment: "homologacion",
      service: "wsfe",
      fetch: fetchMock,
    });

    const firstTicket = await provider();
    const secondTicket = await provider();

    expect(firstTicket).toEqual({
      token: "token-value",
      sign: "sign-value",
      expirationTime: new Date(FUTURE_EXPIRATION),
    });
    expect(secondTicket).toEqual(firstTicket);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = vi.mocked(fetchMock as typeof fetch).mock.calls[0] ?? [];
    const requestXml = String(init?.body ?? "");

    expect(url).toBe("https://wsaahomo.afip.gov.ar/ws/services/LoginCms");
    expect(init?.headers).toMatchObject({ SOAPAction: '""' });
    expect(requestXml).toContain('<loginCms xmlns="http://wsaa.view.sua.dvadac.desein.afip.gov">');
    expect(requestXml).toMatch(/<in0>[A-Za-z0-9+/=]+<\/in0>/);
  });

  it("single-flight: concurrent callers share one loginCms request", async () => {
    const credentials = createTestCertificatePair();
    let resolveFetch: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    ) as unknown as typeof fetch;

    const provider = createWsaaAuthProvider({
      ...credentials,
      environment: "homologacion",
      service: "wsfe",
      fetch: fetchMock,
    });

    const firstPromise = provider();
    const secondPromise = provider();

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    resolveFetch?.(new Response(loginCmsEnvelope(FUTURE_EXPIRATION), { status: 200 }));

    const [firstTicket, secondTicket] = await Promise.all([firstPromise, secondPromise]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(firstTicket.token).toBe("token-value");
    expect(secondTicket).toEqual(firstTicket);
  });

  it("shares a failed refresh without caching it or hiding it behind a failed fallback", async () => {
    const cause = new Error("network down");
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(cause)
      .mockResolvedValueOnce(new Response(loginCmsEnvelope(FUTURE_EXPIRATION)));
    const get = vi.fn<WsaaTicketCache["get"]>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("fallback unavailable"))
      .mockResolvedValue(undefined);
    const provider = createWsaaAuthProvider({
      ...createTestCertificatePair(), service: "wsfe", environment: "homologacion",
      fetch, cache: { get, set: vi.fn(async () => {}) },
    });
    const results = await Promise.allSettled([provider(), provider()]);
    for (const result of results) {
      expect(result).toMatchObject({
        status: "rejected",
        reason: { _tag: "ArcaAuthError", cause: { _tag: "ArcaNetworkError", cause } },
      });
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(provider()).resolves.toMatchObject({ token: "token-value" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("retains the issued ticket when writing to the external cache fails", async () => {
    const cause = new Error("cache offline");
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(loginCmsEnvelope(FUTURE_EXPIRATION)));
    const provider = createWsaaAuthProvider({
      ...createTestCertificatePair(), service: "wsfe", environment: "homologacion", fetch,
      cache: { get: async () => undefined, set: async () => { throw cause; } },
    });
    await expect(provider()).rejects.toBe(cause);
    await expect(provider()).resolves.toMatchObject({ token: "token-value" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("uses the external cache before logging in and writes through on login", async () => {
    const credentials = createTestCertificatePair();
    const fingerprint = computeCertificateFingerprint(credentials.certificate);
    const store = new Map<string, CachedWsaaTicket>();
    const cache: WsaaTicketCache = {
      get: vi.fn(async (key: WsaaTicketCacheKey) => store.get(JSON.stringify(key))),
      set: vi.fn(async (key: WsaaTicketCacheKey, ticket: CachedWsaaTicket) => {
        store.set(JSON.stringify(key), ticket);
      }),
    };
    const fetchMock = vi.fn(
      async () => new Response(loginCmsEnvelope(FUTURE_EXPIRATION), { status: 200 }),
    ) as unknown as typeof fetch;

    const provider = createWsaaAuthProvider({
      ...credentials,
      environment: "homologacion",
      service: "wsfe",
      cache,
      fetch: fetchMock,
    });

    await provider();

    expect(cache.get).toHaveBeenCalledWith({
      environment: "homologacion",
      service: "wsfe",
      certificateFingerprint: fingerprint,
    });
    expect(cache.set).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // A second provider instance (fresh memory) must reuse the external cache.
    const secondFetch = vi.fn(async () => {
      throw new Error("loginCms must not be called when the cache holds a valid ticket");
    }) as unknown as typeof fetch;
    const secondProvider = createWsaaAuthProvider({
      ...credentials,
      environment: "homologacion",
      service: "wsfe",
      cache,
      fetch: secondFetch,
    });

    const ticket = await secondProvider();

    expect(ticket.token).toBe("token-value");
    expect(secondFetch).not.toHaveBeenCalled();
  });

  it("re-checks the external cache when login fails (TA already valid elsewhere)", async () => {
    const credentials = createTestCertificatePair();
    const cachedTicket: CachedWsaaTicket = {
      token: "cached-token",
      sign: "cached-sign",
      generationTime: "2026-01-01T00:00:00.000Z",
      expirationTime: FUTURE_EXPIRATION,
    };
    const getMock = vi
      .fn<() => Promise<CachedWsaaTicket | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue(cachedTicket);
    const cache: WsaaTicketCache = {
      get: getMock as unknown as WsaaTicketCache["get"],
      set: vi.fn(async () => {}),
    };
    const fetchMock = vi.fn(async () => {
      throw new Error("El CEE ya posee un TA valido");
    }) as unknown as typeof fetch;

    const provider = createWsaaAuthProvider({
      ...credentials,
      environment: "homologacion",
      service: "wsfe",
      cache,
      fetch: fetchMock,
    });

    const ticket = await provider();

    expect(ticket.token).toBe("cached-token");
    expect(getMock).toHaveBeenCalledTimes(2);
    expect(cache.set).not.toHaveBeenCalled();
  });

  it("throws ArcaAuthError when login fails and no cached ticket exists", async () => {
    const credentials = createTestCertificatePair();
    const fetchMock = vi.fn(async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;

    const provider = createWsaaAuthProvider({
      ...credentials,
      environment: "homologacion",
      service: "wsfe",
      fetch: fetchMock,
    });

    await expect(provider()).rejects.toBeInstanceOf(ArcaAuthError);
  });

  it("wraps WSAA SOAP faults in ArcaAuthError", async () => {
    const credentials = createTestCertificatePair();
    const faultResponse =
      '<?xml version="1.0" encoding="utf-8"?>' +
      '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">' +
      "<soapenv:Body><soapenv:Fault>" +
      "<faultcode>ns1:cms.cert.expired</faultcode>" +
      "<faultstring>Certificado expirado</faultstring>" +
      "</soapenv:Fault></soapenv:Body></soapenv:Envelope>";
    const fetchMock = vi.fn(async () => new Response(faultResponse, { status: 500 })) as unknown as typeof fetch;

    const provider = createWsaaAuthProvider({
      ...credentials,
      environment: "homologacion",
      service: "wsfe",
      fetch: fetchMock,
    });

    const error = await provider().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ArcaAuthError);
    expect((error as ArcaAuthError).message).toContain("Certificado expirado");
  });

  it("refreshes expiring tickets honoring refreshMarginMs", async () => {
    const credentials = createTestCertificatePair();
    const soonExpiration = new Date(Date.now() + 60_000).toISOString();
    const fetchMock = vi.fn(
      async () => new Response(loginCmsEnvelope(soonExpiration), { status: 200 }),
    ) as unknown as typeof fetch;

    const provider = createWsaaAuthProvider({
      ...credentials,
      environment: "homologacion",
      service: "wsfe",
      refreshMarginMs: 5 * 60_000,
      fetch: fetchMock,
    });

    await provider();
    await provider();

    // Ticket expires within the refresh margin, so each call logs in again.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("ticket caches", () => {
  const key: WsaaTicketCacheKey = {
    environment: "homologacion",
    service: "wsfe",
    certificateFingerprint: "ab".repeat(32),
  };
  const ticket: CachedWsaaTicket = {
    token: "token-value",
    sign: "sign-value",
    generationTime: "2026-01-01T00:00:00.000Z",
    expirationTime: FUTURE_EXPIRATION,
  };

  it("in-memory cache stores tickets per key", async () => {
    const cache = createInMemoryWsaaTicketCache();

    await expect(cache.get(key)).resolves.toBeUndefined();
    await cache.set(key, ticket);
    await expect(cache.get(key)).resolves.toEqual(ticket);
    await expect(cache.get({ ...key, service: "other" })).resolves.toBeUndefined();
  });

  it("file cache persists tickets as JSON files with a key-derived name", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arca-sdk-wsaa-"));

    try {
      const cache = createFileWsaaTicketCache(directory);

      await expect(cache.get(key)).resolves.toBeUndefined();
      await cache.set(key, ticket);
      await expect(cache.get(key)).resolves.toEqual(ticket);

      const files = await readdir(directory);

      expect(files).toEqual([`homologacion-wsfe-${key.certificateFingerprint.slice(0, 16)}.json`]);

      const stored = JSON.parse(await readFile(join(directory, files[0] ?? ""), "utf8")) as CachedWsaaTicket;

      expect(stored).toEqual(ticket);

      // A second cache instance reads the same file.
      await expect(createFileWsaaTicketCache(directory).get(key)).resolves.toEqual(ticket);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("file cache returns undefined for corrupt files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arca-sdk-wsaa-"));

    try {
      const cache = createFileWsaaTicketCache(directory);

      await cache.set(key, ticket);

      const files = await readdir(directory);
      await writeFile(join(directory, files[0] ?? ""), "{not json", "utf8");

      await expect(cache.get(key)).resolves.toBeUndefined();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("createArcaClientPool", () => {
  const credentials = {
    cuit: 20_123_456_786, environment: "homologacion" as const,
    certificatePem: "test certificate", privateKeyPem: "test key",
  };
  function store(token: string) {
    return {
      get: vi.fn(async () => ({
        token, sign: "sig", generationTime: "2026-01-01T00:00:00.000Z", expirationTime: FUTURE_EXPIRATION,
      })),
      set: vi.fn(async () => {}),
    };
  }
  const soap = "<Envelope><Body><FECompTotXRequestResult/></Body></Envelope>";

  it("leaves WSFE requests on the caller's transport even when preconnection is enabled", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(
      "<Envelope><Body><FECompUltimoAutorizadoResult><CbteNro>7</CbteNro></FECompUltimoAutorizadoResult></Body></Envelope>",
    ));
    const pool = createArcaClientPool({ fetch, preconnectWsfe: true });
    expect(pool.prepareWsfe("homologacion")).toBeUndefined();
    expect(createArcaClientPool().prepareWsfe("production")).toBeUndefined();
    const { wsfe } = pool.arca("shop", credentials, store("ticket"));
    await expect(wsfe.FECompUltimoAutorizado({ PtoVta: 1, CbteTipo: 11 }))
      .resolves.toMatchObject({ CbteNro: 7 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([["production", "v2"], ["homologacion", "v3"]] as const)(
    "routes %s CUIT autofill to Padrón %s",
    async (environment, version) => {
      const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(
        `<Envelope><Body><getPersona_${version}Response><personaReturn>` +
        "<datosGenerales><razonSocial>ACME SA</razonSocial></datosGenerales>" +
        `</personaReturn></getPersona_${version}Response></Body></Envelope>`,
      ));
      const pool = createArcaClientPool({ fetch });
      const client = pool.padron("shop", { ...credentials, environment }, store("ticket"));

      await expect(client.getPersona(credentials.cuit)).resolves.toMatchObject({ found: true, razonSocial: "ACME SA" });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledWith(
        resolveArcaEndpoints(environment).padron,
        expect.objectContaining({ body: expect.stringContaining(`<ns1:getPersona_${version} `) }),
      );
    },
  );

  it("shares a ticket without rebinding the first request's store or SOAP diagnostics", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(soap));
    const pool = createArcaClientPool({ fetch });
    const firstStore = store("first");
    const secondStore = store("second");
    const first = pool.arca("shop", credentials, firstStore).wsfe;
    const second = pool.arca("shop", credentials, secondStore).wsfe;
    await first.FECompTotXRequest();
    expect(first.lastRequestXml).toContain("<Token>first</Token>");
    expect(second.lastRequestXml).toBeUndefined();
    await second.FECompTotXRequest();
    expect(second.lastRequestXml).toContain("<Token>first</Token>");
    expect(firstStore.get).toHaveBeenCalledTimes(1);
    expect(secondStore.get).not.toHaveBeenCalled();
  });

  it("isolates owners, service tickets and rotated credentials, evicting the least recent owner", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(soap));
    const pool = createArcaClientPool({ capacity: 2, fetch });
    const cache = store("one");
    const read = (owner: string, config = credentials) => pool.arca(owner, config, cache).wsfe.FECompTotXRequest();
    await read("one");
    await read("two");
    await read("one");
    await read("three");
    await read("one");
    expect(cache.get).toHaveBeenCalledTimes(3);
    await read("two");
    await read("two", { ...credentials, privateKeyPem: "rotated" });
    expect(cache.get).toHaveBeenCalledTimes(5);
    fetch.mockResolvedValueOnce(new Response("<Envelope><Body><personaReturn/></Body></Envelope>"));
    await pool.padron("two", credentials, cache).getPersona(credentials.cuit);
    expect(cache.get).toHaveBeenLastCalledWith(expect.objectContaining({ service: "ws_sr_constancia_inscripcion" }));
  });
});
