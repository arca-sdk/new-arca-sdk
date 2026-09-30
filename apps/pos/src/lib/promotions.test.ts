import { describe, expect, it } from "vitest";
import type { Promotion } from "@arca-sdk/core/invoice";
import { scannedLine, type ScaleScan } from "./barcodes.ts";
import { withPromotion } from "./promotions.ts";

const cookies: Promotion = {
  id: "promo-cookies",
  name: "Galletitas 2 x $4.500",
  discount: { kind: "pack", units: 2, packPriceCents: 450_000 },
};

const chocolate = {
  _id: "p1",
  barcode: "7790001000109",
  name: "Galletitas de chocolate 300g",
  unitPriceCents: 265_000,
  promotionId: "promo-cookies",
};

describe("withPromotion", () => {
  it("prices a member by its promotion and keeps the other fields", () => {
    expect(withPromotion(chocolate, [cookies])).toEqual({
      _id: "p1",
      barcode: "7790001000109",
      name: "Galletitas de chocolate 300g",
      unitPriceCents: 265_000,
      discount: cookies.discount,
      promotionId: "promo-cookies",
    });
  });

  it("leaves a product without a promotion at list price", () => {
    const { promotionId: _promotionId, ...loose } = chocolate;
    expect(withPromotion(loose, [cookies])).toEqual(loose);
  });

  it("drops a promotion the list no longer has, id included", () => {
    expect(withPromotion(chocolate, [])).toEqual({
      _id: "p1",
      barcode: "7790001000109",
      name: "Galletitas de chocolate 300g",
      unitPriceCents: 265_000,
    });
  });

  it("keeps the product's and the promotion's whole-ticket opt-outs apart", () => {
    const notStacking = { ...cookies, globalDiscountApplies: false };
    expect(withPromotion(chocolate, [notStacking])).toMatchObject({
      promotionGlobalDiscountApplies: false,
    });
    expect(
      withPromotion({ ...chocolate, globalDiscountApplies: false }, [cookies]),
    ).toMatchObject({ discount: cookies.discount, globalDiscountApplies: false });
  });

  it("drops the promotion with the discount on a scale label", () => {
    const scale: ScaleScan = {
      template: { template: "20PPPPPIIIIIX", amountDecimals: 2, quantityDecimals: 3 },
      catalogBarcodes: [chocolate.barcode],
      amountCents: 450_000,
    };
    const line = scannedLine(
      "2000123004500",
      withPromotion(
        { ...chocolate, globalDiscountApplies: false },
        [{ ...cookies, globalDiscountApplies: false }],
      ),
      scale,
    );
    expect(line.discount).toBeUndefined();
    expect(line.promotionId).toBeUndefined();
    // The promotion's opt-out goes with it; the product's stays.
    expect(line.promotionGlobalDiscountApplies).toBeUndefined();
    expect(line.globalDiscountApplies).toBe(false);
  });
});
