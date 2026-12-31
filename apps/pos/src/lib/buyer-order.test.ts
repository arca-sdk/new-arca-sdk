import { expect, it } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { orderPreview } from "./buyer-order.ts";

const order = {
  _id: "private-abc123" as Id<"storeOrders">,
  createdAt: 1700000000000,
  state: "unpaid" as const,
  expiresAt: 1700001800000,
  pickedUp: false,
  canPay: true,
  hasCheckout: true,
  buyerName: "Ana Pérez",
  store: { name: "Almacén", slug: "almacen", checkoutNote: "Retiro en caja" },
  items: [{ name: "Yerba", quantity: 2, totalCents: 2800 }],
  totalCents: 2800,
};

it("limits the order document to the summary, keeping payment details live-only", () => {
  expect(orderPreview(order)).toStrictEqual({
    number: "ABC123",
    state: "unpaid",
    pickedUp: false,
    firstName: undefined,
    store: { name: "Almacén", slug: "almacen" },
    items: order.items,
    totalCents: 2800,
  });
  expect(orderPreview({ ...order, state: "paid" }).firstName).toBe("Ana");
  expect(orderPreview({ ...order, state: "refunded" }).firstName).toBeUndefined();
});
