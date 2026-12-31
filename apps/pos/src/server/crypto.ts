import { env } from "#/env";
import { seal, unseal, type EncryptedValue } from "./sealed-value";

export type { EncryptedValue };

function encryptionKey(): Buffer {
  return Buffer.from(env.CONFIG_ENCRYPTION_KEY, "base64");
}

/**
 * Encrypts ARCA key material before it leaves the server. Convex only ever
 * stores the ciphertext, so reading the row — through the API or the
 * dashboard — reveals nothing without CONFIG_ENCRYPTION_KEY.
 */
export function encrypt(plaintext: string, scope?: string): EncryptedValue {
  return seal(encryptionKey(), plaintext, scope);
}

/**
 * Reverses {@link encrypt}. Throws when the ciphertext was written under a
 * different key (GCM authentication failure), which is what a rotated
 * CONFIG_ENCRYPTION_KEY looks like.
 */
export function decrypt(value: EncryptedValue, scope?: string): string {
  try {
    return unseal(encryptionKey(), value, scope);
  } catch (error) {
    throw new Error(
      "No se pudo descifrar el certificado o la clave privada. Si cambió CONFIG_ENCRYPTION_KEY, volvé a cargarlos en Configuración.",
      { cause: error },
    );
  }
}
