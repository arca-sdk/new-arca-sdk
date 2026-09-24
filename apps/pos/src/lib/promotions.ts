import {
  applyPromotions,
  type AppliedDiscount,
  type Promotion,
  type PromotableProduct,
} from "@arca-sdk/core/invoice";

/**
 * Past this many members a promotion's product count reads "1000+" instead
 * of reading every row (see promotions.promotionProductCounts).
 */
export const COUNTED_PRODUCTS_LIMIT = 1000;

/**
 * The product as the ticket sells it: priced by the promotion it belongs
 * to (see `applyPromotions`), with the promotion's id so the register pools
 * the units of every line it priced; or at list price, without a stale
 * promotion, when it has none, the promotion is gone or the rule is not a
 * discount at its price. Shared by the register (offline copy) and the
 * server (live catalog), so both price a scan the same way.
 */
export function withPromotion<P extends PromotableProduct>(
  product: P,
  promotions: readonly Promotion[],
): Omit<P, "promotionId" | "discount" | "globalDiscountApplies"> &
  AppliedDiscount {
  const {
    promotionId: _promotionId,
    discount: _discount,
    globalDiscountApplies: _global,
    ...rest
  } = product;
  return { ...rest, ...applyPromotions(product, promotions) };
}
