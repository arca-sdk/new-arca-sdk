# arca-sdk

Monorepo for creating legal electronic invoices in Argentina against the ARCA
(ex AFIP) web services. The SDK uses WSAA for authentication, WSFEv1 for
electronic invoicing and Padrón for taxpayer details.

## Layout

- `packages/core` — `@arca-sdk/core` supports WSAA, WSFEv1 and Padrón. SOAP
  transport implemented with native `fetch` (no `soap` dependency), CMS signing
  for WSAA login, typed request/response for all 22 WSFEv1 operations, and a
  pluggable `WsaaTicketCache` for persisting the 12-hour access ticket. Two
  browser/Convex-safe subpaths carry the domain logic every app shares:
  `@arca-sdk/core/invoice` (invoice classes, discounts, IVA math, receptor
  rules, validators) and `@arca-sdk/core/format` (ARS money, voucher and
  Buenos Aires date formatting, price-input parsing).
- `packages/ui` — `@arca-sdk/ui`: shadcn-style primitives on Base UI plus the
  receipt-domain form pieces (invoice class selector, receptor fields).
- `packages/settings` — `@arca-sdk/settings` shares the ARCA setup form and
  its server-side lookup across web, POS and restaurant. The lookup uses
  draft or saved credentials to query Padrón and WSFE independently. Only
  the final confirmation saves the configuration.
- `packages/print` — `@arca-sdk/print`: ESC/POS thermal ticket rendering, the
  ARCA QR and the WebUSB print button.
- `packages/reports` — `@arca-sdk/reports`: what the POS and the web app's
  Comprobantes (receipts day by day) and Informes (sales over a period)
  pages share: the page frames, day and period pickers, totals tiles,
  charts, the cierre de caja card, receipt status badges, and the pure
  period and receipt-sum logic behind them. It sits on core, ui and print;
  each app keeps its own Convex queries and what only it records.
- `packages/config` — `@arca-sdk/config`: the tsconfig presets and the
  Vite/Vitest config the apps extend, so build settings exist once.
- `apps/pos` — point of sale (barcode catalog, stock, ticket printing, and
  an online store at `/store/<slug>` that sells the catalog with Mercado
  Pago Checkout Pro) and
  `apps/restaurant` — tables/comandas with optional ARCA settlement. Both share
  the web app's stack and packages.
- `apps/pos-desktop` — Electron desktop version of the POS: a hardened window
  around the deployed `apps/pos` that adds what a browser cannot do, printing
  to network (TCP 9100) printers, plus the device choosers for USB and serial
  printers, register-safe shortcuts and an offline start. The shell lives in `packages/desktop` so other
  apps can get a desktop version too.
- `apps/web` — TanStack Start website (Vite, React, Tailwind v4, shadcn on
  Base UI), multi-user with Clerk authentication. Convex stores each user's
  certificate and private key (encrypted at rest), CUIT/config, cached WSAA
  tickets, and invoice history. SOAP calls run in server functions only.
- `docs/` — [SDK API contract](docs/core-api-contract.md) and
  [WSFEv1 reference](docs/arca-wsfev1-reference.md). ARCA publishes the
  [WSFEv1 developer manual](https://www.arca.gob.ar/fe/ayuda/documentos/wsfev1-RG-4291.pdf)
  and [invoice QR specification](https://arca.gob.ar/fe/qr/documentos/QRespecificaciones.pdf).

## Working with Effect

The SDK exposes [Promise and Effect APIs](packages/core/README.md#composing-calls-with-effect).
All three apps share WSAA logins through `createArcaClientPool`. Each request
supplies its own authenticated ticket store. The browser-safe core subpaths
keep arithmetic, formatting and search independent of the Effect runtime.

In the POS, `runOrgEffect` authenticates a Convex handler and translates
expected failures into `ConvexError` data. Add operator-facing errors to the
`PosError` schema and decode them with `errorMessage` on the page.
Mercado Pago uses Effect's HTTP client and response schemas. Printer
transports use scopes to release devices and writers on failure.

## Getting started

```sh
pnpm install
pnpm test
pnpm check
pnpm lint           # Oxlint, with the shadcn design-system and React Compiler rules
pnpm --filter @arca-sdk/core build
```

The SDK build and tests work without credentials. For a full `pnpm build`,
configure the apps first. See the setup guides for [web](apps/web/README.md),
[POS](apps/pos/README.md), [restaurant](apps/restaurant/README.md) and
[landing](apps/landing/README.md).

Keep secrets in each app's ignored `.env.local` or your deployment's secret
store. Use synthetic data in tests and bug reports. Omit certificates, private
keys, WSAA tickets, raw SOAP messages, real invoices and personal tax IDs.

Set `CLERK_APP_ORIGIN` per web or POS deployment to its exact HTTPS origin
without a path or trailing slash. By default, the web app uses Vercel's
production domain and the POS uses `https://pos.sur.uno`. Vercel previews
of the `dev` branch also trust their branch URL unless you set an explicit
origin. Local development adds the app's localhost port. For a custom POS
domain, also update `POS_HOSTNAMES` in `apps/pos/src/lib/storefront-host.ts`.

### Working in a git worktree

Every app keeps its secrets in `apps/<app>/.env.local` and its data in a local
Convex deployment under `apps/<app>/.convex/`, both git-ignored, so a fresh
worktree has neither. Instead of copying them by hand, run once inside the
worktree:

```sh
pnpm worktree:setup            # every app that has a .env.local in the main checkout
pnpm worktree:setup pos --force  # one app, replacing what the worktree already has
```

It installs dependencies and builds the `@arca-sdk/*` packages if needed, then
for each app copies `.env.local` from the main checkout, takes a consistent
snapshot of the main checkout's Convex database and file storage, registers the
copy as its own deployment (`anonymous-<app>-<worktree>`) on free ports, and
sets `CLERK_FRONTEND_API_URL` on it from the Clerk publishable key. The dev
server port is written as `PORT` in the app's `.env.local`; `pnpm dev` reads
it, and the Clerk middleware trusts that `http://localhost:<PORT>` origin, so
the main checkout and any number of worktrees run side by side without
touching each other's ports or data. Ports already given to another worktree
are never reused, even while that worktree is not running, and two setups
started at the same time take turns so they cannot pick the same ones. If a
worktree set up before that rule shares ports with another one, the script
warns, and `--force` moves it to free ports. Details and flags:
`scripts/worktree-setup.mjs`.

## Environments

Homologación (testing) is the default; production is a per-config switch stored
in Convex. Endpoints:

| Service | Homologación | Production |
| --- | --- | --- |
| WSAA | `https://wsaahomo.afip.gov.ar/ws/services/LoginCms` | `https://wsaa.afip.gov.ar/ws/services/LoginCms` |
| WSFEv1 | `https://wswhomo.afip.gov.ar/wsfev1/service.asmx` | `https://servicios1.afip.gov.ar/wsfev1/service.asmx` |
| Padrón | `https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA5` | `https://aws.arca.gob.ar/sr-padron/webservices/personaServiceA5` |

CUIT autofill uses the environment selected in the form. Production calls Padrón v2
and homologación calls v3. [ARCA schedules v3 for production in February 2027](https://www.arca.gob.ar/ws/documentacion/catalogo.asp).
WSFE authorization works independently.

## CI

`.github/workflows/ci.yml` runs on every pull request and on pushes to `main`:
`pnpm install --frozen-lockfile`, then `pnpm lint` (Oxlint), `pnpm check`
(`tsc --noEmit` in every package, after building `@arca-sdk/core`) and
`pnpm test` (Vitest). It needs no secrets or env vars because the apps'
`vite build` is never part of it.

`pnpm lint` runs Oxlint over the whole repo with
[`@shadcn/lint`](https://github.com/shadcn-ui/lint), configured in
`.oxlintrc.json`. Its rules check how the apps use the shared components and
the theme: no restyling a component through `className`, theme colors instead
of the raw Tailwind palette, no arbitrary values or inline styles. They are
warnings for now, so they don't fail CI; turn a rule into an error once its
findings are fixed.

The apps build with [React Compiler](https://react.dev/learn/react-compiler)
(set up in `packages/config/src/vite.ts`), which memoizes components and hooks
on its own and silently skips any that break the Rules of React. Oxlint's
`react` rules (`purity`, `refs`, `immutability`, `set-state-in-effect`…) flag
those components; they are warnings too, except `rules-of-hooks`, an error.

`.github/workflows/convex-preview-cleanup.yml` runs when a pull request closes
and deletes the Convex preview deployments Vercel created for its branch (one
per app), so merged branches do not sit on the team's deployment quota until
Convex expires them. It needs the `CONVEX_TEAM_ACCESS_TOKEN` repository secret,
a Convex team access token. The same script runs by hand with
`pnpm convex:delete-previews <branch ...> [--dry-run]`.

## Requirements

- Node.js 26.x, pnpm 12
- An ARCA certificate + private key authorized for the `wsfe` service
  for live requests (see [web setup](apps/web/README.md) for each environment)

## License

The project is available under the [MIT License](LICENSE).
The WSDL files in `packages/core/wsdl` come from ARCA's web services
and retain their original terms.
