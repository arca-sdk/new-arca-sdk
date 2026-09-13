# @arca-sdk/payments

Payment-terminal integrations shared by the apps. Today: **Mercado Pago
Point** through the Orders API.

- `lib/mercadopago-point` — fetch-only client: create / get / cancel a `point`
  order, list terminals, switch PDV ↔ STANDALONE, simulate an outcome in the
  sandbox; plus `mapOrderStatus`, `paymentInfoFromOrder`, `formatOrderAmount`.
- `lib/mercadopago-webhook` — `x-signature` verification (Web Crypto, so it
  runs inside a Convex HTTP action; deliveries older than five minutes are
  rejected as replays) and parsing of `orders` notifications.
- `lib/terminal-payment` — the vendor-agnostic charge lifecycle the apps'
  Convex rows follow (`pending → approved | failed | …`), transition rules,
  `PaymentInfo`, Spanish labels.
- `components/terminal-payment-panel` — follows one charge: polls while
  pending, emits the factura on approval, cancel / retry / close.
- `components/terminal-payment-list` — charges without a factura yet.
- `components/mercadopago-settings` — token, terminal, operating mode and the
  webhook URL to register.

The components take the app's server functions as props; nothing here talks
to Convex or Clerk directly.
