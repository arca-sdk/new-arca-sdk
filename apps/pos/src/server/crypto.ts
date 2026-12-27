import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { env } from "#/env";

/** AES-256-GCM ciphertext, as stored in Convex. */
export interface EncryptedValue {
  ciphertext: string;
  iv: string;
  authTag: string;
}

/** GCM's standard nonce size. */
const IV_BYTES = 12;

function encryptionKey(): Buffer {
  return Buffer.from(env.CONFIG_ENCRYPTION_KEY, "base64");
}

/**
 * Encrypts ARCA key material before it leaves the server. Convex only ever
 * stores the ciphertext, so reading the row — through the API or the
 * dashboard — reveals nothing without CONFIG_ENCRYPTION_KEY.
 */
export function encrypt(plaintext: string, scope?: string): EncryptedValue {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  if (scope) cipher.setAAD(Buffer.from(scope));
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);

  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

/**
 * Reverses {@link encrypt}. Throws when the ciphertext was written under a
 * different key (GCM authentication failure), which is what a rotated
 * CONFIG_ENCRYPTION_KEY looks like.
 */
export function decrypt(value: EncryptedValue, scope?: string): string {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    Buffer.from(value.iv, "base64"),
  );
  if (scope) decipher.setAAD(Buffer.from(scope));
  decipher.setAuthTag(Buffer.from(value.authTag, "base64"));

  try {
    return Buffer.concat([
      decipher.update(Buffer.from(value.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch (error) {
    throw new Error(
      "No se pudo descifrar el certificado o la clave privada. Si cambió CONFIG_ENCRYPTION_KEY, volvé a cargarlos en Configuración.",
      { cause: error },
    );
  }
}
