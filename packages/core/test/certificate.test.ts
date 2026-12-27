import { createPrivateKey, createPublicKey } from "node:crypto";
import forge from "node-forge";
import { describe, expect, it, vi } from "vitest";
import { generateCertificateRequest } from "../src/certificate";
import { ArcaConfigurationError } from "../src/errors";

const owner = { cuit: "20-12345678-6", organization: "Almacén del Sur" };

describe("ARCA certificate request", () => {
  it("signs a PKCS#10 request with the matching RSA key and the ARCA subject", async () => {
    const { csrPem, privateKeyPem } = await generateCertificateRequest(owner);
    const request = forge.pki.certificationRequestFromPem(csrPem);
    expect(request.verify()).toBe(true);
    expect(request.signatureOid).toBe(forge.pki.oids.sha256WithRSAEncryption);
    expect(request.subject.getField("C").value).toBe("AR");
    expect(forge.util.decodeUtf8(request.subject.getField("O").value)).toBe(owner.organization);
    expect(request.subject.getField("CN").value).toBe("arcasdk");
    expect(request.subject.getField({ name: "serialNumber" }).value).toBe("CUIT 20123456786");
    const key = createPrivateKey(privateKeyPem);
    expect(key.asymmetricKeyDetails?.modulusLength).toBe(2048);
    const publicKey = createPublicKey(forge.pki.publicKeyToPem(request.publicKey!));
    expect(publicKey.equals(createPublicKey(key))).toBe(true);
    expect(csrPem).not.toContain("PRIVATE KEY");
  });

  it("checks the owner before generating keys", async () => {
    for (const input of [
      { ...owner, cuit: "20123456780" },
      { ...owner, cuit: "00000000000" },
      { ...owner, organization: " " },
      { ...owner, alias: "alias/invalid" },
      { ...owner, organization: "a".repeat(65) },
    ]) {
      await expect(generateCertificateRequest(input)).rejects.toThrow(ArcaConfigurationError);
    }
  });

  it("requires a secure context", async () => {
    vi.stubGlobal("crypto", undefined);
    try {
      await expect(generateCertificateRequest(owner)).rejects.toThrow("Web Crypto");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
