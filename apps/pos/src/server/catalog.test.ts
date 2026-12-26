import { createFakeConvex } from "@arca-sdk/config/convex-fake";
import { getFunctionName } from "convex/server";
import { describe, expect, it } from "vitest";
import { api } from "../../convex/_generated/api";
import * as products from "../../convex/products";
import * as promotions from "../../convex/promotions";
import schema from "../../convex/schema";
import * as stock from "../../convex/stock";
import { MAX_PICKED_PRODUCTS } from "../lib/labels";
import { errorMessage, posErrorOf, UNEXPECTED_ERROR_MESSAGE } from "../lib/errors";

function catalog() {
  return createFakeConvex({
    schema,
    modules: { products, promotions, stock },
    functionName: getFunctionName,
    identity: { subject: "one", o: { id: "shop" } },
  });
}

const milk = { barcode: "1234", name: "Leche", unitPriceCents: 1200 };
const offer = { name: "Oferta", discount: { kind: "price", salePriceCents: 1100 } };

describe("catalog mutations", () => {
  it("refuses a price increase that would put a member above list and keeps the original rule", async () => {
    const db = catalog();
    const { mutation } = db.client;
    const id = await mutation(api.promotions.upsertPromotion, offer);
    await mutation(api.products.upsertProduct, { ...milk, promotionId: id });
    const failure = await mutation(api.promotions.upsertPromotion, {
      ...offer,
      id,
      discount: { kind: "price", salePriceCents: 1300 },
    }).catch(posErrorOf);
    expect(failure).toMatchObject({
      _tag: "PromotionAboveListPriceError",
      productName: milk.name,
    });
    expect(db.row(id)?.discount).toEqual(offer.discount);
  });

  it("delivers field errors and unknown barcodes as data and hides authentication defects", async () => {
    const db = catalog();
    const { mutation } = db.client;
    expect(
      await mutation(api.promotions.upsertPromotion, {
        ...offer,
        discount: { kind: "percent", percent: 100 },
      }).catch(errorMessage),
    ).toContain("entre 1 y 99");
    const promotionId = await mutation(api.promotions.upsertPromotion, offer);
    const add = () =>
      mutation(api.promotions.addProductToPromotion, { promotionId, barcode: milk.barcode });
    expect(await add().catch(errorMessage)).toBe("El código 1234 no está en el catálogo.");
    db.setIdentity({ subject: "other", o: { id: "other-shop" } });
    expect(await add().catch(errorMessage)).toBe("La promo ya no existe.");
    db.setIdentity(null);
    expect(await add().catch(errorMessage)).toBe(UNEXPECTED_ERROR_MESSAGE);
  });

  it("rolls back a batch on the first invalid product and only increments the version once per change", async () => {
    const db = catalog();
    const batch = (price: number) =>
      db.client.mutation(api.products.importProducts, {
        products: [milk, { ...milk, barcode: "5678", unitPriceCents: price }],
      });
    expect(await batch(-1).catch(posErrorOf)).toMatchObject({
      _tag: "InvalidProductError",
      barcode: "5678",
    });
    expect(db.rows("products")).toHaveLength(0);
    expect(db.rows("catalogVersions")).toHaveLength(0);
    await batch(1300);
    await batch(1300);
    expect(db.rows("products").map((row) => row.catalogVersion)).toEqual([1, 1]);
    expect(await db.client.query(api.products.catalogVersion)).toBe(1);
  });

  it("keeps stale labels pending and enforces the same batch limit on reads and writes", async () => {
    const db = catalog();
    const id = await db.client.mutation(api.products.upsertProduct, milk);
    const mark = (printed: { id: string; labelChangedAt?: number }[]) =>
      db.client.mutation(api.products.markLabelsPrinted, { printed });
    const [row] = await db.client.query(api.products.productsByIds, { ids: [id, id] });
    expect(await mark([{ id, labelChangedAt: row.labelChangedAt - 1 }])).toEqual([]);
    expect(db.row(id)?.labelPending).toBe(true);
    const ids = Array.from({ length: MAX_PICKED_PRODUCTS + 1 }, () => id);
    const batchError = { _tag: "LabelBatchTooLargeError", limit: MAX_PICKED_PRODUCTS };
    expect(
      await db.client.query(api.products.productsByIds, { ids }).catch(posErrorOf),
    ).toMatchObject(batchError);
    expect(await mark(ids.map((id) => ({ id }))).catch(posErrorOf)).toMatchObject(batchError);
    expect(await mark([{ id, labelChangedAt: row.labelChangedAt }])).toEqual([id]);
  });

  it("sends F3 only tracked stock for active products in the current shop", async () => {
    const db = catalog();
    const { query, mutation } = db.client;
    const id = await mutation(api.products.upsertProduct, {
      ...milk,
      stockQuantity: 0,
    });
    const untracked = await mutation(api.products.upsertProduct, {
      ...milk,
      barcode: "5678",
    });
    const stock = () => query(api.products.stockByIds, { ids: [id, untracked, id] });
    expect(await stock()).toEqual([{ _id: id, stockQuantity: 0 }]);
    await mutation(api.stock.receiveStock, { productId: id, delta: 3 });
    expect(await stock()).toEqual([{ _id: id, stockQuantity: 3 }]);
    db.setIdentity({ subject: "two", o: { id: "other-shop" } });
    expect(await stock()).toEqual([]);
    db.setIdentity({ subject: "one", o: { id: "shop" } });
    await mutation(api.products.removeProduct, { id });
    expect(await stock()).toEqual([]);
  });

  it("journals only successful stock changes and refuses deleted products", async () => {
    const db = catalog();
    const productId = await db.client.mutation(api.products.upsertProduct, milk);
    const receive = (delta: number) =>
      db.client.mutation(api.stock.receiveStock, { productId, delta });
    expect(await receive(0).catch(posErrorOf)).toMatchObject({
      _tag: "InvalidStockDeltaError",
    });
    expect(await receive(2)).toBe(2);
    await db.client.mutation(api.products.removeProduct, { id: productId });
    expect(await receive(1).catch(errorMessage)).toBe("Producto inexistente.");
    expect(db.rows("stockMovements")).toMatchObject([{ delta: 2, reason: "initial" }]);
  });
});
