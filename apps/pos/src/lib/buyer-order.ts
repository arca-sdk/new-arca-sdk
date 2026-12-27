import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";

type BuyerOrder = NonNullable<FunctionReturnType<typeof api.storefront.order>>;

/**
 * Only the fields displayed on the read-only order page may travel in HTML.
 * The checkout link, store instructions and browser-local time wait for the
 * live result. The buyer sees their first name only on a paid order.
 */
export function orderPreview(order: BuyerOrder) {
  const { status, paymentStatus, store, totalCents } = order;
  return {
    number: order._id.slice(-6).toUpperCase(),
    status,
    paymentStatus,
    firstName: status === "paid" ? order.buyerName.split(" ")[0] : undefined,
    store: store && { name: store.name, slug: store.slug },
    items: order.items.map(({ name, quantity, totalCents }) => ({
      name,
      quantity,
      totalCents,
    })),
    totalCents,
  };
}
