import forge from "node-forge";
import { normalizeCuit, type ArcaCuit } from "./cuit";
import { ArcaConfigurationError } from "./errors";

export interface CertificateRequest {
  /** PKCS#10 request to submit to ARCA. */
  csrPem: string;
  /** Unencrypted RSA key. Keep private and use with the certificate ARCA returns. */
  privateKeyPem: string;
}

/**
 * Prepare a new ARCA enrollment locally, without contacting the portal.
 * Use the certificate owner's CUIT, which may differ from the represented CUIT.
 * https://www.arca.gob.ar/ws/WSASS/html/generarcsr.html
 */
export async function generateCertificateRequest(options: {
  cuit: ArcaCuit;
  organization: string;
  /** Optional client name for a new portal alias. */
  alias?: string;
}): Promise<CertificateRequest> {
  const cuit = normalizeCuit(options.cuit);
  if (String(cuit).length !== 11) throw new ArcaConfigurationError("Invalid certificate CUIT.");
  const organization = options.organization.trim();
  if (!organization || organization.length > 64 || /[\r\n\0]/.test(organization)) {
    throw new ArcaConfigurationError("Expected an organization name of 1 to 64 characters.");
  }

  const alias = options.alias ?? "arcasdk";
  if (!/^[a-zA-Z0-9]{1,50}$/.test(alias)) {
    throw new ArcaConfigurationError(
      "Expected an alphanumeric certificate alias of 1 to 50 characters.",
    );
  }

  // Forge's async RSA API uses native crypto in Node and Web Crypto in browsers.
  // Do not fall back to JS key generation on an insecure origin.
  if (!globalThis.crypto?.subtle) throw new Error("Web Crypto is unavailable.");
  const pair = await new Promise<forge.pki.rsa.KeyPair>((resolve, reject) => {
    forge.pki.rsa.generateKeyPair({ bits: 2048 }, (error, keys) =>
      error ? reject(error) : resolve(keys),
    );
  });
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = pair.publicKey;
  csr.setSubject([
    { name: "countryName", value: "AR" },
    // Forge expects an ASN.1 type here, despite its declaration as a class.
    { name: "organizationName", value: organization, valueTagClass: Number(forge.asn1.Type.UTF8) },
    { name: "commonName", value: alias },
    { name: "serialNumber", value: `CUIT ${cuit}` },
  ]);
  csr.sign(pair.privateKey, forge.md.sha256.create());
  return {
    csrPem: forge.pki.certificationRequestToPem(csr),
    privateKeyPem: forge.pki.privateKeyToPem(pair.privateKey),
  };
}
