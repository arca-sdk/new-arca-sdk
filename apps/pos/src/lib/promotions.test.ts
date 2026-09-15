import { describe, expect, it } from "vitest";
import type { Promotion } from "@arca-sdk/core/invoice";
import { scannedLine, type ScaleScan } from "./barcodes.ts";
import { withPromotion } from "./promotions.ts";

const cookies: Promotion = {
  id: "promo-cookies",
  name: "Galletitas 2 x $4.500",
  target: { kind: "tag", tag: "Galletitas" },
  discount: { kind: "pack", units: 2, packPriceCents: 450_000 },
};

const chocolate = {
  _id: "p1",
  barcode: "7790001000109",
  name: "Galletitas de chocolate 300g",
  unitPriceCents: 265_000,
  tags: ["Galletitas"],
};

describe("withPromotion", () => {
  it("prices a tagged product by its promotion and keeps the other fields", () => {
    expect(withPromotion(chocolate, [cookies])).toEqual({
      _id: "p1",
      barcode: "7790001000109",
      name: "Galletitas de chocolate 300g",
      unitPriceCents: 265_000,
      tags: ["Galletitas"],
      discount: cookies.discount,
      promotionId: "promo-cookies",
    });
  });

  it("leaves an untagged product at list price, without a stale promotion", () => {
    expect(withPromotion({ ...chocolate, tags: [] }, [cookies])).toEqual({
      ...chocolate,
      tags: [],
    });
  });

  it("drops the promotion with the discount on a scale label", () => {
    const scale: ScaleScan = {
      template: { template: "20PPPPPIIIIIX", amountDecimals: 2, quantityDecimals: 3 },
      catalogBarcode: chocolate.barcode,
      amountCents: 450_000,
    };
    const line = scannedLine(
      "2000123004500",
      withPromotion(chocolate, [cookies]),
      scale,
    );
    expect(line.discount).toBeUndefined();
    expect(line.promotionId).toBeUndefined();
  });
});
