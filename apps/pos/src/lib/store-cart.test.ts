import { describe, expect, it } from "vitest";
import {
  addToCart,
  checkoutTokenForCart,
  newCheckoutToken,
  cartUnits,
  parseStoredCart,
  removeFromCart,
  setCartQuantity,
} from "./store-cart.ts";
import { MAX_LINE_QUANTITY, MAX_ORDER_LINES } from "./store.ts";

describe("addToCart", () => {
  it("appends a new product and grows one already in the cart", () => {
    let lines = addToCart([], "a", 1);
    lines = addToCart(lines, "b", 2);
    lines = addToCart(lines, "a", 3);
    expect(lines).toEqual([
      { productId: "a", quantity: 4 },
      { productId: "b", quantity: 2 },
    ]);
    expect(cartUnits(lines)).toBe(6);
  });

  it("caps the units of a line and the number of lines", () => {
    expect(addToCart([{ productId: "a", quantity: 998 }], "a", 5)).toEqual([
      { productId: "a", quantity: MAX_LINE_QUANTITY },
    ]);
    const full = Array.from({ length: MAX_ORDER_LINES }, (_, index) => ({
      productId: `p${index}`,
      quantity: 1,
    }));
    expect(addToCart(full, "new", 1)).toHaveLength(MAX_ORDER_LINES);
  });
});

describe("setCartQuantity", () => {
  it("sets in place and removes at zero", () => {
    const lines = [
      { productId: "a", quantity: 1 },
      { productId: "b", quantity: 1 },
    ];
    expect(setCartQuantity(lines, "a", 5)).toEqual([
      { productId: "a", quantity: 5 },
      { productId: "b", quantity: 1 },
    ]);
    expect(setCartQuantity(lines, "a", 0)).toEqual([{ productId: "b", quantity: 1 }]);
    expect(removeFromCart(lines, "b")).toEqual([{ productId: "a", quantity: 1 }]);
  });
});

describe("parseStoredCart", () => {
  it("reads what the cart wrote", () => {
    expect(parseStoredCart('[{"productId":"a","quantity":2}]')).toEqual([
      { productId: "a", quantity: 2 },
    ]);
  });

  it("drops broken lines, merges repeats and survives junk", () => {
    expect(
      parseStoredCart(
        '[{"productId":"a","quantity":2},{"productId":"a","quantity":1},{"productId":3},{"productId":"b","quantity":0},null]',
      ),
    ).toEqual([{ productId: "a", quantity: 3 }]);
    expect(parseStoredCart("not json")).toEqual([]);
    expect(parseStoredCart('{"productId":"a"}')).toEqual([]);
    expect(parseStoredCart(null)).toEqual([]);
  });
});

it("recovers only the submitted cart and leaves later cross-tab edits alone", () => {
  const lines = [{ productId: "one", quantity: 1 }];
  const token = newCheckoutToken();
  const raw = JSON.stringify({ token, lines });
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  expect(newCheckoutToken()).not.toBe(token);
  expect(checkoutTokenForCart(raw, lines)).toBe(token);
  expect(checkoutTokenForCart(raw, addToCart(lines, "one", 1))).toBeNull();
  expect(checkoutTokenForCart(raw, addToCart(lines, "two", 1))).toBeNull();
  expect(checkoutTokenForCart("broken", lines)).toBeNull();
});
