import type { NetContent } from "@arca-sdk/core/format";

/**
 * The pack size of a product row, reading the legacy `weightGrams` field
 * (whole grams, from before net content had a unit) as grams. Rows saved
 * through the catalog form move to `netContent` and drop the old field, so
 * this is only needed while unsaved rows remain.
 */
export function netContentOf(product: {
  netContent?: NetContent;
  weightGrams?: number;
}): NetContent | undefined {
  if (product.netContent !== undefined) return product.netContent;
  if (product.weightGrams !== undefined) {
    return { quantity: product.weightGrams, unit: "g" };
  }
  return undefined;
}
