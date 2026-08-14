import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import forge from "node-forge";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ARCA_COMPATIBLE_TLS_CIPHERS, createArcaFetch } from "../src";

function createTlsCertificatePair(): { certificate: string; privateKey: string } {
  const keys = forge.pki.rsa.generateKeyPair({ bits: 2048, workers: 0 });
  const certificate = forge.pki.createCertificate();

  certificate.publicKey = keys.publicKey;
  certificate.serialNumber = "02";
  certificate.validity.notBefore = new Date("2026-01-01T00:00:00.000Z");
  certificate.validity.notAfter = new Date("2027-01-01T00:00:00.000Z");
  certificate.setSubject([{ name: "commonName", value: "localhost" }]);
  certificate.setIssuer([{ name: "commonName", value: "localhost" }]);
  certificate.setExtensions([
    { name: "subjectAltName", altNames: [{ type: 2, value: "localhost" }] },
  ]);
  certificate.sign(keys.privateKey, forge.md.sha256.create());

  return {
    certificate: forge.pki.certificateToPem(certificate),
    privateKey: forge.pki.privateKeyToPem(keys.privateKey),
  };
}

describe("createArcaFetch", () => {
  let server: Server;
  let baseUrl: string;
  let certificate: string;
  let lastRequest: {
    method?: string | undefined;
    soapAction?: string | undefined;
    body?: string | undefined;
  };

  beforeAll(async () => {
    const pair = createTlsCertificatePair();
    certificate = pair.certificate;
    lastRequest = {};

    server = createServer({ key: pair.privateKey, cert: pair.certificate }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        lastRequest = {
          method: req.method,
          soapAction: req.headers.soapaction as string | undefined,
          body: Buffer.concat(chunks).toString("utf8"),
        };
        res.writeHead(200, { "Content-Type": "text/xml; charset=utf-8" });
        res.end("<ok>1</ok>");
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `https://localhost:${port}`;
  }, 30_000);

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  it("completes a TLS round trip offering the ECDHE-only cipher list", async () => {
    const arcaFetch = createArcaFetch({ ca: certificate });

    const response = await arcaFetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '"urn:test"' },
      body: "<request/>",
    });

    expect(response.status).toBe(200);
    expect(response.ok).toBe(true);
    expect(response.headers.get("content-type")).toBe("text/xml; charset=utf-8");
    await expect(response.text()).resolves.toBe("<ok>1</ok>");
    expect(lastRequest.method).toBe("POST");
    expect(lastRequest.soapAction).toBe('"urn:test"');
    expect(lastRequest.body).toBe("<request/>");
  });

  it("honors a custom cipher list option", async () => {
    const arcaFetch = createArcaFetch({
      ca: certificate,
      ciphers: ARCA_COMPATIBLE_TLS_CIPHERS.split(":")[0] ?? ARCA_COMPATIBLE_TLS_CIPHERS,
    });

    const response = await arcaFetch(baseUrl, { method: "POST", body: "x" });

    expect(response.status).toBe(200);
  });

  it("rejects unsupported body types with a clear error", async () => {
    const arcaFetch = createArcaFetch({ ca: certificate });

    await expect(
      arcaFetch(baseUrl, { method: "POST", body: new FormData() }),
    ).rejects.toThrow(/string or Uint8Array/);
  });
});
