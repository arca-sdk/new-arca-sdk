import { once } from "node:events";
import { createServer, globalAgent, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import type { TLSSocket } from "node:tls";
import forge from "node-forge";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ARCA_COMPATIBLE_TLS_CIPHERS, createArcaFetch } from "../src";
import { createTransportFetch } from "../src/http/fetch";

function createTlsCertificatePair(): { certificate: string; privateKey: string } {
  const keys = forge.pki.rsa.generateKeyPair({ bits: 2048, workers: 0 });
  const certificate = forge.pki.createCertificate();

  certificate.publicKey = keys.publicKey;
  certificate.serialNumber = "02";
  certificate.validity.notBefore = new Date(Date.now() - 60_000);
  certificate.validity.notAfter = new Date(Date.now() + 86_400_000);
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
  const connections: TLSSocket[] = [];
  const requests: string[] = [];
  let lastRequest: {
    port?: number | undefined;
    method?: string | undefined;
    soapAction?: string | undefined;
    body?: string | undefined;
  };

  beforeAll(async () => {
    const pair = createTlsCertificatePair();
    certificate = pair.certificate;
    lastRequest = {};

    server = createServer({ key: pair.privateKey, cert: pair.certificate }, (req, res) => {
      requests.push(String(req.headers.soapaction));
      // As on WSFE, the lookup socket cannot carry the next POST.
      res.setHeader("Connection", "close");
      if (req.url === "/drop" && req.headers.soapaction === actions.second) {
        req.socket.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        lastRequest = {
          port: req.socket.remotePort,
          method: req.method,
          soapAction: req.headers.soapaction as string | undefined,
          body: Buffer.concat(chunks).toString("utf8"),
        };
        res.writeHead(200, { "Content-Type": "text/xml; charset=utf-8" });
        res.end("<ok>1</ok>");
      });
    });
    server.on("secureConnection", (socket) => connections.push(socket));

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

  const actions = { first: '"urn:last"', second: '"urn:authorize"' };
  const lookupInit = { method: "POST", headers: { SOAPAction: actions.first }, body: "<lookup/>" };

  it.each(["connection", "secureConnection"])("uses the initial socket at %s for the lookup", async (event) => {
    const sent = requests.length;
    const opened = once(server, event);
    const url = new URL("/lookup", baseUrl);
    const fetch = createTransportFetch({ ca: certificate }, { ...actions, initialUrl: url });
    const [socket] = await opened;
    const port = socket.remotePort;
    expect(requests.length).toBe(sent);
    await fetch(url, lookupInit);
    expect(lastRequest).toMatchObject({ port, soapAction: actions.first, body: "<lookup/>" });
    fetch.discard();
    expect(requests.slice(sent)).toEqual([actions.first]);
  });

  it("closes an unused first connection without sending HTTP bytes", async () => {
    const opened = once(server, "secureConnection");
    const fetch = createTransportFetch({ ca: certificate }, { ...actions, initialUrl: new URL(baseUrl) });
    const [socket] = await opened;
    const closed = once(socket, "close");
    fetch.discard();
    await closed;
    expect(socket.bytesRead).toBe(0);
  });

  it("closes a discarded request even before Node assigns its socket", async () => {
    const inUse = () => Object.values(globalAgent.sockets).flat();
    const existing = new Set(inUse());
    const fetch = createTransportFetch({ ca: certificate }, { ...actions, initialUrl: new URL(baseUrl) });
    const pending = inUse().find((socket) => socket && !existing.has(socket));
    fetch.discard();
    expect(pending).toBeDefined();
    await vi.waitFor(() => expect(pending?.destroyed).toBe(true));
  });

  it("sends no data to the hinted endpoint if the actual lookup URL differs", async () => {
    const opened = once(server, "secureConnection");
    const fetch = createTransportFetch({ ca: certificate }, { ...actions, initialUrl: new URL("/hint", baseUrl) });
    const [socket] = await opened;
    const closed = once(socket, "close");
    await fetch(baseUrl + "/actual", lookupInit);
    fetch.discard();
    await closed;
    expect(socket.bytesRead).toBe(0);
    expect(lastRequest.body).toBe("<lookup/>");
  });

  it("verifies the certificate when the first handshake is still pending", async () => {
    const sent = requests.length;
    const fetch = createTransportFetch({}, { ...actions, initialUrl: new URL(baseUrl) });
    await expect(fetch(baseUrl, lookupInit)).rejects.toThrow(/self.signed/i);
    expect(requests.length).toBe(sent);
  });

  async function lookup(path = "/pair") {
    const fetch = createTransportFetch({ ca: certificate }, actions);
    const start = connections.length;
    const sent = requests.length;
    const post = (action: string, signal?: AbortSignal, target = path) =>
      fetch(baseUrl + target, {
        method: "POST",
        headers: { SOAPAction: action },
        body: "<request/>",
        ...(signal && { signal }),
      });
    await post(actions.first);
    await vi.waitFor(() => expect(connections.length).toBe(start + 2));
    const spare = connections.slice(start).find((socket) => socket.bytesRead === 0);
    expect(spare).toBeDefined();
    expect(requests.slice(sent)).toEqual([actions.first]);
    return { post, spare: spare!, sent, start };
  }

  it("prepares a second TLS connection without sending any part of the second request early", async () => {
    const { post, sent, start } = await lookup();
    expect((await post(actions.second, new AbortController().signal)).ok).toBe(true);
    expect(connections.length).toBe(start + 2);
    expect(requests.slice(sent)).toEqual([actions.first, actions.second]);
    expect(lastRequest.body).toBe("<request/>");
  });

  it("expires an unused reservation without sending a request, then connects normally", async () => {
    const { post, spare, sent, start } = await lookup();
    await vi.waitFor(() => expect(spare.destroyed).toBe(true), { timeout: 4_000 });
    expect(requests.slice(sent)).toEqual([actions.first]);
    expect((await post(actions.second)).ok).toBe(true);
    expect(connections.length).toBe(start + 3);
    expect(requests.slice(sent)).toEqual([actions.first, actions.second]);
  });

  it("uses a fresh connection if the peer closed the unused one", async () => {
    const { post, spare, sent, start } = await lookup();
    const client = Object.values(globalAgent.sockets).flat().find(
      (socket) => socket?.localPort === spare.remotePort,
    );
    if (!client) throw new Error("Missing client socket for the spare connection");
    const closed = new Promise<void>((resolve) => client.once("close", () => resolve()));
    spare.destroy();
    await closed;
    expect((await post(actions.second)).ok).toBe(true);
    expect(connections.length).toBe(start + 3);
    expect(requests.slice(sent)).toEqual([actions.first, actions.second]);
  });

  it("discards the reservation for a different endpoint", async () => {
    const { post, spare, start } = await lookup();
    expect((await post(actions.second, undefined, "/other")).ok).toBe(true);
    expect(connections.length).toBe(start + 3);
    await vi.waitFor(() => expect(spare.destroyed).toBe(true));
  });

  it("discards the unsent POST when reconciliation needs a different operation", async () => {
    const { post, spare, sent } = await lookup();
    expect((await post('"urn:consult"')).ok).toBe(true);
    await vi.waitFor(() => expect(spare.destroyed).toBe(true));
    expect(requests.slice(sent)).toEqual([actions.first, '"urn:consult"']);
  });

  it("retains certificate verification on both connections", async () => {
    const fetch = createTransportFetch({}, actions);
    const sent = requests.length;
    await expect(fetch(baseUrl, { method: "POST", headers: { SOAPAction: actions.first } }))
      .rejects.toThrow(/self.signed/i);
    expect(requests.length).toBe(sent);
  });

  it("honors cancellation before the second POST", async () => {
    const { post, spare, sent } = await lookup();
    await expect(post(actions.second, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(spare.destroyed).toBe(true));
    expect(requests.slice(sent)).toEqual([actions.first]);
  });

  it("propagates a lost response on the prepared connection without retrying the POST", async () => {
    const { post, sent, start } = await lookup("/drop");
    await expect(post(actions.second)).rejects.toThrow();
    expect(requests.slice(sent)).toEqual([actions.first, actions.second]);
    expect(connections.length).toBe(start + 2);
  });
});
