# web — Facturador ARCA (Factura C)

Multi-user web app for issuing Argentine **Factura C** electronic invoices
against ARCA's (ex AFIP) WSFEv1 SOAP service, built on:

- [TanStack Start](https://tanstack.com/start) (file-based routes, server functions)
- [Clerk](https://clerk.com) for authentication
- [Convex](https://convex.dev) as the database (config, WSAA ticket cache, invoice history)
- TanStack Query + `@convex-dev/react-query` for live data in the browser
- `@arca-sdk/core` (workspace package) for WSAA auth + WSFEv1 calls
- shadcn UI ("base-nova" style on Base UI) + Tailwind v4

## Auth model

Login is required. Each Clerk user is an independent tenant with their own
CUIT, certificate, point of sale, WSAA tickets and invoice history:

- Every row in `arcaConfig`, `wsaaTickets` and `invoices` carries a `userId`
  (the Clerk subject), and every Convex function derives it from the verified
  JWT via `ctx.auth.getUserIdentity()` — never from an argument.
- The browser talks to Convex through `ConvexProviderWithClerk`; server
  functions mint a Convex-audience token with `auth().getToken()` and build a
  **per-request** `ConvexHttpClient` (a shared one would leak identities
  across concurrent requests).
- `/` and `/settings` live under the pathless `_authed` layout route, which
  redirects to `/sign-in` when there is no session.
- The ARCA certificate and private key are encrypted with AES-256-GCM
  (`CONFIG_ENCRYPTION_KEY`) before being written to Convex, so key material is
  never readable from the database or the Convex API — only the server can
  decrypt it.

## Setup

1. **Install dependencies** (from the repo root):

   ```sh
   pnpm install
   ```

2. **Create the Convex deployment** (first run only). From `apps/web`:

   ```sh
   npx convex dev
   ```

   This provisions a dev deployment (or a local anonymous one), pushes the
   schema/functions in `convex/`, writes `VITE_CONVEX_URL` into `.env.local`,
   and regenerates fully-typed code in `convex/_generated/`. Until this runs,
   `convex/_generated/` contains the untyped fallback (`AnyApi`) produced by
   `npx convex codegen`, which is enough to build the app.

   Keep `npx convex dev` running while developing so schema changes deploy.

   If the deployment still holds rows from the single-user schema, the push
   fails because they have no `userId`. There is no migration — clear the
   tables (this needs no deployed code, so it works even while the push is
   failing):

   ```sh
   : > /tmp/empty.jsonl
   for t in arcaConfig invoices wsaaTickets; do
     npx convex import --replace --yes --table "$t" --format jsonLines /tmp/empty.jsonl
   done
   ```

3. **Set up Clerk**:

   1. Create an application at [dashboard.clerk.com](https://dashboard.clerk.com)
      and copy the publishable and secret keys.
   2. Under **JWT templates**, create a template from the **Convex** blueprint.
      It must be named exactly `convex`; leave the claims as they are.
   3. Copy the template's **Issuer** URL (the Clerk Frontend API, e.g.
      `https://verb-noun-00.clerk.accounts.dev`) and set it on the *Convex*
      deployment — not in `.env.local` — so `convex/auth.config.ts` can
      validate tokens:

      ```sh
      npx convex env set CLERK_FRONTEND_API_URL https://verb-noun-00.clerk.accounts.dev
      ```

4. **Environment variables** — see `.env.example`:

   - `VITE_CONVEX_URL` (required): Convex deployment URL. Written by
     `npx convex dev` into `.env.local`.
   - `CONVEX_URL` (optional): server-side override, defaults to
     `VITE_CONVEX_URL`.
   - `VITE_CLERK_PUBLISHABLE_KEY` / `CLERK_SECRET_KEY` (required): Clerk API
     keys.
   - `CONFIG_ENCRYPTION_KEY` (required): 32-byte base64 key that encrypts the
     ARCA certificate and private key at rest (and the Mercado Pago access
     token). Generate one with `openssl rand -base64 32` and keep it —
     rotating it makes stored credentials undecryptable and every user has
     to re-upload them.
   - `VITE_CONVEX_SITE_URL` (optional): the deployment's `…convex.site` host,
     written by `npx convex dev`; only used to show the Mercado Pago webhook
     URL in settings.
   - On the Convex deployment, `MERCADOPAGO_WEBHOOK_SECRET` (optional): the
     webhook secret from Mercado Pago's dashboard, needed for signed
     notifications (`npx convex env set MERCADOPAGO_WEBHOOK_SECRET …`).

5. **Run the app**:

   ```sh
   pnpm dev        # vite dev on http://localhost:4000
   ```

6. **Sign up** at `/sign-up`, then **configure ARCA** at `/settings`: CUIT,
   environment (homologación by default), point of sale, X.509 certificate
   (PEM) and private key (PEM, write-only — it is never displayed again). Each
   account configures its own credentials. Use "Probar conexión" to run
   `FEDummy` and verify ARCA's app/db/auth servers are up.

## Getting the ARCA certificate

1. Generate a private key and a CSR, e.g.:

   ```sh
   openssl genrsa -out arca.key 2048
   openssl req -new -key arca.key -subj "/C=AR/O=YourName/CN=arca-sdk/serialNumber=CUIT 20123456789" -out arca.csr
   ```

2. **Homologación (testing):** in the ARCA portal, use *WSASS –
   Autogestión de certificados de homologación* to paste the CSR and obtain a
   certificate, then authorize it for the `wsfe` service with your CUIT.

3. **Producción:** use *Administración de Certificados Digitales* to upload
   the CSR, then bind the certificate/alias to the *Facturación Electrónica*
   (`wsfe`) web service via *Administrador de Relaciones de Clave Fiscal*.

4. Paste the certificate PEM and the key PEM into `/settings`.

Homologación notes:

- Homologación is a separate world: it needs its own certificate (issued via
  WSASS), its own point of sale, and its voucher numbering is independent.
- CAEs issued there are not fiscally valid — use it to try the flow end to
  end before switching the environment to Producción.

## How invoice creation works

`createInvoice` is a TanStack Start **server function** (`src/server/functions.ts`);
all SOAP traffic happens on the server, never in the browser and not inside
Convex. The flow:

1. Resolves the Clerk session (`requireSession`), then loads *that user's*
   config from Convex (`arcaConfig` table) with a `ConvexHttpClient` carrying
   their token, and decrypts the certificate and private key; fails with a
   clear error if they haven't configured ARCA yet.
2. Builds an `@arca-sdk/core` client, cached per user + credential digest (a
   bounded LRU). Dropping a client would discard its in-memory WSAA ticket,
   and WSAA refuses a second login while the previous ticket is still valid —
   so one user's request must never evict another's. WSAA login tickets are
   also persisted in the Convex `wsaaTickets` table
   (`ConvexWsaaTicketCache`), keyed by user + environment + service +
   certificate fingerprint, so a ticket (~12h lifetime) survives server
   restarts.
3. Claims the request's operation id in Convex (`invoiceOperations`), then
   emits through `emitVoucher` from `@arca-sdk/core`, which calls
   `FECompUltimoAutorizado` for the configured point of sale and voucher
   type and increments the last authorized number. The number is noted on
   the claim before the request is sent: if ARCA's answer is lost, the
   voucher is looked up with `FECompConsultar` (right away, and again on the
   retry) rather than emitted a second time.
4. Calls `FECAESolicitar` with: Concepto 1 (products), DocTipo 99 / DocNro 0
   (unidentified final consumer), `CondicionIVAReceptorId` 5 (consumidor
   final), today's date in `America/Argentina/Buenos_Aires`, `MonId` "PES",
   `MonCotiz` 1, and `ImpTotal = ImpNeto = amount` with every other amount 0 —
   WSFE rejects any VAT on a Factura C. The VAT contained in the amount (at
   21%) is still derived, stored and printed on the ticket as discriminated
   VAT, the same lines a Factura B shows.
5. Inspects `Resultado`, `CAE`, `CAEFchVto`, `Errors` and `Observaciones`
   (business rejections are data, not exceptions), records the outcome in the
   Convex `invoices` table, and returns a typed summary to the UI.

The home page (`/`) shows the amount form (Enter submits), the result (CAE,
voucher number, expiration — or ARCA's error/observation codes on rejection)
and a live history of the signed-in user's latest 20 invoices via Convex
`useQuery`.

Note that two accounts configured with the same CUIT and point of sale can
race between `FECompUltimoAutorizado` and `FECAESolicitar` and try to use the
same voucher number; ARCA rejects the loser. Nothing serializes that today.

## Charging on a Mercado Pago Point terminal

With a **Point Smart** paired to the account, the app can push the typed
amount to the terminal and emit the factura automatically once the payment is
approved:

1. **Settings › Mercado Pago Point**: paste the production access token of a
   Mercado Pago Developers application (stored encrypted like the ARCA key
   material), list the account's terminals, pick one and **switch it to PDV
   mode** (integrated; restart the device afterwards). In PDV mode the
   terminal no longer accepts amounts typed on it — it only charges what the
   app sends.
2. **Cobrar con Point** (or **… e imprimir**) creates a Mercado Pago order
   (`POST /v1/orders`, type `point`) for the amount; the customer picks card
   or QR and installments on the device. The request (amount, class,
   receiver) is frozen server-side in the `terminalPayments` table.
3. When Mercado Pago reports the charge approved, the app emits the factura
   under the same `operationId` claim as a manual emission (so it can never
   be issued twice), records brand, last four digits, installments and the
   authorization code on the invoice row and the ticket, and prints if asked.
   A failed emission (WSFE down, ARCA rejection) leaves the charge in the
   **Cobros con Point sin terminar** list to retry from.

How the app learns the outcome:

- **Webhook** (recommended): in Mercado Pago Developers › Webhooks register
  `https://<deployment>.convex.site/webhooks/mercadopago` for the *Order
  (Mercado Pago)* topic and store the secret with
  `npx convex env set MERCADOPAGO_WEBHOOK_SECRET …`. `convex/http.ts` checks
  the HMAC in `x-signature` and updates the row; the browser, subscribed to
  it, reacts at once.
- **Polling**: while a charge is pending the app also re-reads it every 5 s
  (`GET /v1/orders/{id}`), so without a webhook — e.g. in local development —
  everything still works, just a few seconds slower.

Sandbox: use the application's *test* access token, the virtual terminal
`NEWLAND_N950__SBX0000001`, and resolve the order with
`POST /v1/orders/{id}/events` (`{"status":"processed","payment_method_type":"credit_card","payment_method_id":"visa"}`).

Payments typed directly on the terminal (STANDALONE mode) never reach the app
and produce no factura.

## Scripts

```sh
pnpm dev      # dev server on :4000
pnpm build    # production build (vite + nitro)
pnpm preview  # preview the production build
pnpm check    # tsc --noEmit
```
