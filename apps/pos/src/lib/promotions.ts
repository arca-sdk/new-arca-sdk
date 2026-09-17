import {
  applyPromotions,
  type AppliedDiscount,
  type Promotion,
  type PromotableProduct,
} from "@arca-sdk/core/invoice";

/**
 * The product as the ticket sells it: its own discount, or the one of the
 * first of its tags that has a promotion (see `applyPromotions`), with the
 * promotion's id so the register pools the units of every line it priced.
 * Shared by the register (offline copy) and the server (live catalog), so
 * both price a scan the same way.
 */
export function withPromotion<P extends PromotableProduct>(
  product: P,
  promotions: readonly Promotion[],
): Omit<P, "discount" | "globalDiscountApplies"> & AppliedDiscount {
  const {
    discount: _discount,
    globalDiscountApplies: _global,
    ...rest
  } = product;
  return { ...rest, ...applyPromotions(product, promotions) };
}
