import { MAX_LINE_QUANTITY, MAX_ORDER_LINES } from "./store.ts";

/**
 * The buyer's cart, as the browser keeps it between visits: which products
 * and how many of each. Names and prices are never stored here; the cart
 * page reads them live from the store, so a price change shows before the
 * buyer pays, and the server prices the order again anyway.
 */
export interface StoreCartLine {
  productId: string;
  quantity: number;
}

function clampQuantity(quantity: number): number {
  return Math.min(MAX_LINE_QUANTITY, Math.max(1, Math.floor(quantity)));
}

/**
 * The cart stored under a store's key, or an empty one for anything that
 * is not a list of lines (a value another version wrote, or nothing).
 * Broken lines are dropped and repeated products merged.
 */
export function parseStoredCart(raw: string | null): StoreCartLine[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  let lines: StoreCartLine[] = [];
  for (const entry of parsed) {
    if (
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as StoreCartLine).productId === "string" &&
      typeof (entry as StoreCartLine).quantity === "number" &&
      Number.isFinite((entry as StoreCartLine).quantity) &&
      (entry as StoreCartLine).quantity >= 1
    ) {
      lines = addToCart(
        lines,
        (entry as StoreCartLine).productId,
        (entry as StoreCartLine).quantity,
      );
    }
  }
  return lines;
}

/**
 * Adds `quantity` units of a product: the line grows when the product is
 * already in the cart, else a new line goes at the end. A cart at its line
 * limit takes no new product (it still grows the lines it has).
 */
export function addToCart(
  lines: readonly StoreCartLine[],
  productId: string,
  quantity: number,
): StoreCartLine[] {
  const existing = lines.find((line) => line.productId === productId);
  if (existing) {
    return lines.map((line) =>
      line === existing
        ? { productId, quantity: clampQuantity(line.quantity + quantity) }
        : line,
    );
  }
  if (lines.length >= MAX_ORDER_LINES) return [...lines];
  return [...lines, { productId, quantity: clampQuantity(quantity) }];
}

/** Sets a line's quantity in place; zero or less removes it. */
export function setCartQuantity(
  lines: readonly StoreCartLine[],
  productId: string,
  quantity: number,
): StoreCartLine[] {
  if (quantity < 1) return removeFromCart(lines, productId);
  return lines.map((line) =>
    line.productId === productId ? { productId, quantity: clampQuantity(quantity) } : line,
  );
}

export function removeFromCart(
  lines: readonly StoreCartLine[],
  productId: string,
): StoreCartLine[] {
  return lines.filter((line) => line.productId !== productId);
}

/** Units in the cart, for the badge on the cart button. */
export function cartUnits(lines: readonly StoreCartLine[]): number {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}

/** The localStorage key a store's cart lives under. */
export function cartStorageKey(slug: string): string {
  return `store-cart:${slug}`;
}

/**
 * The private order token stays in this tab only. Save it before submitting:
 * if the response gets lost, the cart can still find its own reservation.
 */
export function pendingCheckoutKey(slug: string): string {
  return `store-checkout:${slug}`;
}

export function checkoutTokenForCart(raw: string | null, lines: readonly StoreCartLine[]) {
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as { token?: string; lines?: StoreCartLine[] };
    if (
      typeof saved.token !== "string" ||
      !/^[a-f0-9]{64}$/.test(saved.token) ||
      !Array.isArray(saved.lines) ||
      lines.length !== saved.lines.length
    )
      return null;
    return lines.every(
      ({ productId, quantity }, i) =>
        saved.lines?.[i]?.productId === productId && saved.lines?.[i]?.quantity === quantity,
    )
      ? saved.token
      : null;
  } catch {
    return null;
  }
}

export function newCheckoutToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
