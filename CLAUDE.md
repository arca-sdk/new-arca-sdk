I'm Alejandro, the maintainer of this repository.

This is a glossary of the terms used in this project.

Arca: previously known as Afip, it is the tax authority in Argentina. It is responsible for issuing invoices and managing tax-related data.
Receipt ("Comprobante electrónico" in spanish): this can be:
1. Invoice ("factura" in spanish)
2. Delivery note ("remito" in spanish)
3. Credit note ("nota de crédito" in spanish), which is something that the seller issues to the buyer to cancel, reduce, or correct the value of a previously issued invoice. It serves to deduct money from an account, whether for merchandise returns, pricing errors, or subsequent discounts.
* Product returns: When the customer returns some or all of the purchased merchandise.
* Billing errors: If a higher amount was charged by mistake or a price was incorrectly applied.
* Bonuses or discounts: To grant a price reduction after the invoice has been issued.
* Cancellation of transactions: When a sale or service is canceled entirely.
8. Debit note ("nota de débito" in spanish, which is a way to increase the amount of a previous invoice. This is either because of billing error, late payment interest or additional expenses like shipping).

A lot of features you implement will be related to the receipt creation, printing, etc. Remember to always see if other apps will also need these features when implementing them in an app.

## Shared code

The three apps share one stack and most of their domain logic, so duplication
is the main thing to avoid:

- Pure invoice/receipt logic (classes, discounts, IVA, receptor rules,
  validators) goes in `@arca-sdk/core/invoice`; money/date/voucher formatting
  and price-input parsing go in `@arca-sdk/core/format`. Both are safe to
  import from the browser, server functions and Convex functions — do that
  instead of mirroring a helper inside an app.
- Thermal ticket rendering lives in `@arca-sdk/print`; UI primitives and
  receipt-form pieces in `@arca-sdk/ui`; payment-terminal integrations
  (Mercado Pago Point client, webhook verification, the charge panel and
  settings card) in `@arca-sdk/payments`; tsconfig/Vite/Vitest presets in
  `@arca-sdk/config`.
- Dependency versions used by two or more packages live in the `catalog:` of
  `pnpm-workspace.yaml`; reference them with `"catalog:"`.
- Before adding a helper to an app, grep the other apps and `packages/` for
  it. If two apps need it, it belongs in a package.
