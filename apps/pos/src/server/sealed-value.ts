import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** AES-256-GCM ciphertext, as stored in Convex. */
export interface EncryptedValue {
  ciphertext: string;
  iv: string;
  authTag: string;
}

/** GCM's standard nonce size. */
const IV_BYTES = 12;

export function seal(key: Buffer, plaintext: string, scope?: string): EncryptedValue {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  if (scope) cipher.setAAD(Buffer.from(scope));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);

  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

export function unseal(key: Buffer, value: EncryptedValue, scope?: string): string {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(value.iv, "base64"));
  if (scope) decipher.setAAD(Buffer.from(scope));
  decipher.setAuthTag(Buffer.from(value.authTag, "base64"));

  return Buffer.concat([
    decipher.update(Buffer.from(value.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
}
