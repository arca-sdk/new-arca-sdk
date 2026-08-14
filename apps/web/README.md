# web — Facturador ARCA (Factura C)

Small single-user web app for issuing Argentine **Factura C** electronic
invoices against ARCA's (ex AFIP) WSFEv1 SOAP service, built on:

- [TanStack Start](https://tanstack.com/start) (file-based routes, server functions)
- [Convex](https://convex.dev) as the database (config, WSAA ticket cache, invoice history)
- TanStack Query + `@convex-dev/react-query` for live data in the browser
- `@arca-sdk/core` (workspace package) for WSAA auth + WSFEv1 calls
- shadcn UI ("base-nova" style on Base UI) + Tailwind v4

There is no auth/login yet: the app assumes a single trusted user.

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

3. **Environment variables** — see `.env.example`:

   - `VITE_CONVEX_URL` (required): Convex deployment URL. Written by
     `npx convex dev` into `.env.local`.
   - `CONVEX_URL` (optional): server-side override, defaults to
     `VITE_CONVEX_URL`.

4. **Run the app**:

   ```sh
   pnpm dev        # vite dev on http://localhost:3000
   ```

5. **Configure ARCA** at `/settings`: CUIT, environment (homologación by
   default), point of sale, X.509 certificate (PEM) and private key (PEM,
   write-only — it is never displayed again). Use "Probar conexión" to run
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

1. Loads the singleton config from Convex (`arcaConfig` table) via
   `ConvexHttpClient`; fails with a clear error if the app is not configured.
2. Builds a memoized `@arca-sdk/core` client. WSAA login tickets are cached in
   the Convex `wsaaTickets` table (`ConvexWsaaTicketCache`) keyed by
   environment + service + certificate fingerprint, with the SDK's in-memory
   single-flight cache on top, so a ticket (~12h lifetime) is reused across
   requests and server restarts.
3. Calls `FECompUltimoAutorizado` for the configured point of sale and voucher
   type 11 (Factura C) and increments the last authorized number.
4. Calls `FECAESolicitar` with: Concepto 1 (products), DocTipo 99 / DocNro 0
   (unidentified final consumer), `CondicionIVAReceptorId` 5 (consumidor
   final), today's date in `America/Argentina/Buenos_Aires`, `MonId` "PES",
   `MonCotiz` 1, and `ImpTotal = ImpNeto = amount` with every other amount 0 —
   Factura C carries no VAT breakdown.
5. Inspects `Resultado`, `CAE`, `CAEFchVto`, `Errors` and `Observaciones`
   (business rejections are data, not exceptions), records the outcome in the
   Convex `invoices` table, and returns a typed summary to the UI.

The home page (`/`) shows the amount form (Enter submits), the result (CAE,
voucher number, expiration — or ARCA's error/observation codes on rejection)
and a live history of the latest 20 invoices via Convex `useQuery`.

## Scripts

```sh
pnpm dev      # dev server on :3000
pnpm build    # production build (vite + nitro)
pnpm preview  # preview the production build
pnpm check    # tsc --noEmit
```
