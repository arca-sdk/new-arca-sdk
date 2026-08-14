import { ArcaConfigurationError } from "./errors";

export type ArcaCuit = number | string;

const CUIT_CHECK_DIGIT_WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2] as const;

/**
 * Normalizes a CUIT given as number or string (separators allowed) to its
 * 11-digit numeric form and validates the mod-11 check digit.
 */
export function normalizeCuit(cuit: ArcaCuit): number {
  if (typeof cuit === "number" && (!Number.isSafeInteger(cuit) || cuit < 0)) {
    throw new ArcaConfigurationError("CUIT must be a non-negative safe integer.");
  }

  const digits = typeof cuit === "number" ? String(cuit) : cuit.replaceAll(/\D/g, "");

  if (!/^\d{11}$/.test(digits)) {
    throw new ArcaConfigurationError("CUIT must contain exactly 11 digits.");
  }

  let sum = 0;

  for (let index = 0; index < CUIT_CHECK_DIGIT_WEIGHTS.length; index += 1) {
    sum += Number(digits[index]) * (CUIT_CHECK_DIGIT_WEIGHTS[index] ?? 0);
  }

  const expectedCheckDigit = (11 - (sum % 11)) % 11;
  const actualCheckDigit = Number(digits[10]);

  if (expectedCheckDigit === 10 || expectedCheckDigit !== actualCheckDigit) {
    throw new ArcaConfigurationError(`CUIT ${digits} has an invalid check digit.`);
  }

  return Number(digits);
}
