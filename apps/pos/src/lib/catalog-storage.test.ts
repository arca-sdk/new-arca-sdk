import { describe, expect, it } from "vitest";
import { isStoredCatalog } from "./catalog-storage.ts";

const entry = {
  _id: "p1",
  barcode: "7790001000101",
  name: "Yerba mate 1kg",
  unitPriceCents: 845_000,
};

describe("isStoredCatalog", () => {
  it("accepts a copy in the current format", () => {
    expect(
      isStoredCatalog({ format: 1, version: 3, counter: "c1", entries: [entry] }),
    ).toBe(true);
    expect(
      isStoredCatalog({ format: 1, version: 0, counter: null, entries: [] }),
    ).toBe(true);
  });

  it("accepts the optional fields of an entry when well formed", () => {
    const promoted = {
      ...entry,
      promotionId: "k57promo",
      discount: { kind: "nForM", buy: 2, pay: 1 },
      globalDiscountApplies: false,
    };
    expect(
      isStoredCatalog({ format: 1, version: 3, counter: "c1", entries: [promoted] }),
    ).toBe(true);
  });

  it("rejects an entry whose optional fields are malformed", () => {
    for (const bad of [
      { promotionId: 7 },
      { globalDiscountApplies: "false" },
      { discount: "10%" },
      { discount: { kind: "bogus", percent: 10 } },
      { discount: { kind: "pack", units: 2 } },
    ]) {
      expect(
        isStoredCatalog({
          format: 1,
          version: 3,
          counter: "c1",
          entries: [{ ...entry, ...bad }],
        }),
      ).toBe(false);
    }
  });

  it("rejects a copy in another format", () => {
    expect(
      isStoredCatalog({ format: 0, version: 3, counter: "c1", entries: [entry] }),
    ).toBe(false);
  });

  it("rejects a record the register could not use", () => {
    expect(isStoredCatalog(undefined)).toBe(false);
    expect(isStoredCatalog({ format: 1, version: 3, counter: "c1" })).toBe(false);
    expect(
      isStoredCatalog({ format: 1, version: NaN, counter: "c1", entries: [] }),
    ).toBe(false);
    expect(
      isStoredCatalog({ format: 1, version: 3, counter: 7, entries: [] }),
    ).toBe(false);
    const { name: _, ...nameless } = entry;
    expect(
      isStoredCatalog({ format: 1, version: 3, counter: "c1", entries: [nameless] }),
    ).toBe(false);
    expect(
      isStoredCatalog({
        format: 1,
        version: 3,
        counter: "c1",
        entries: [{ ...entry, unitPriceCents: "845000" }],
      }),
    ).toBe(false);
  });
});
