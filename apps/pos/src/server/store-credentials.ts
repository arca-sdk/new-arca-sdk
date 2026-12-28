import { hkdfSync } from "node:crypto";
import { seal, unseal, type EncryptedValue } from "./sealed-value";

/**
 * The web server and Convex share STORE_SERVER_SECRET. Keep the credential
 * key separate from the credential used to submit a cart. Neither the master
 * secret nor the ARCA encryption key travels in a Convex function argument.
 */
function derive(secret: string, purpose: string) {
  if (secret.length < 32) throw new Error("Falta configurar STORE_SERVER_SECRET.");
  return Buffer.from(hkdfSync("sha256", secret, "pos-store-v1", purpose, 32));
}

export function cartAuthorization(secret: string): string {
  return derive(secret, "cart").toString("base64url");
}

type Field = "token" | "webhook";

export function sealStoreSecret(secret: string, orgId: string, field: Field, value: string) {
  return seal(derive(secret, "credentials"), value, `${orgId}:${field}`);
}

export function readStoreSecret(
  secret: string,
  orgId: string,
  field: Field,
  value: EncryptedValue,
) {
  return unseal(derive(secret, "credentials"), value, `${orgId}:${field}`);
}
