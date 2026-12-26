import { expect, it } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { orderPreview } from "./buyer-order.ts";

const order = {
  _id: "private-abc123" as Id<"storeOrders">,
  createdAt: 1700000000000,
  status: "pending" as const,
  paymentStatus: undefined,
  buyerName: "Ana Pérez",
  store: { name: "Almacén", slug: "almacen", checkoutNote: "Retiro en caja" },
  checkoutUrl: "https://example.com/private",
  items: [{ name: "Yerba", quantity: 2, totalCents: 2800 }],
  totalCents: 2800,
};

it("limits the order document to the summary, keeping payment details live-only", () => {
  expect(orderPreview(order)).toStrictEqual({
    number: "ABC123",
    status: "pending",
    paymentStatus: undefined,
    firstName: undefined,
    store: { name: "Almacén", slug: "almacen" },
    items: order.items,
    totalCents: 2800,
  });
  expect(orderPreview({ ...order, status: "paid" }).firstName).toBe("Ana");
});
