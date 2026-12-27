# @arca-sdk/portal

Certificate enrollment in a temporary Chromium browser. The POS offers two
ways to sign in. The desktop helper lets the operator enter their Clave Fiscal
on ARCA's site. Hosted POS enrollment sends it to the application server for
one sign-in. Both paths check the selected holder before requesting a certificate.

## Hosted POS on Vercel

The POS settings page calls [the admin-only POST endpoint](../../apps/pos/src/server/hosted-arca.ts)
for the holder's own CUIT. The server uses `@arca-sdk/portal/hosted`, Playwright
and a fresh headless Chromium process per request. Only executable extraction
is shared. The 180-second deadline leaves time for closing the browser and
returning the result. Additional verification or choosing a represented entity
requires the local or manual path. Never enable request body logging, Playwright
debug logs, tracing, screenshots or replay on an enrollment session.

The server stores a temporary encrypted recovery copy before issuance and
updates it after certificate verification. Recovery is scoped to the original
business, administrator and environment. The copy expires after 24 hours or
is removed when that request is saved or discarded. The Clave Fiscal and
browser cookies are excluded. See the [POS deployment notes](../../apps/pos/README.md#conexión-con-arca).

## Try the local helper in an app

The POS desktop build includes the helper. It uses an installed Chrome or
Edge, or Playwright Chromium. To launch a browser app from the repository
root, replace the example origin with the trusted deployment that should
receive the new key. Use HTTPS or localhost.

```sh
pnpm install --frozen-lockfile
pnpm --filter @arca-sdk/portal... build
pnpm --filter @arca-sdk/portal install-browser
pnpm arca:connect http://localhost:4000
```

The last command expects the app to be running. Sign in to the app in this
window, open Settings and select **Conectar con ARCA**. A configured business
opens on **Editar credenciales** first. The normal website without a local
helper still supports manual import and browser-generated requests.

1. Select homologación or production. Leave CUIT blank to take it from ARCA,
   or enter it to require a match.
2. Sign in on ARCA's site. Choose the business if ARCA presents a selector.
   For testing, use the person signed in to WSASS. The corresponding certificate
   service must already be enabled.
3. Review the holder, alias, environment, destination and services on the local
   confirmation screen. WSFE is required. Padrón is opt-in.
4. The helper generates a key, submits only the CSR to the portal and checks
   the resulting certificate's CUIT, validity and public key before requesting
   service access. The app receives the pair, queries available points of sale
   and waits for explicit save. It never issues an invoice or creates a point.

## Use from a local application

```ts
import { connectArca } from "@arca-sdk/portal";

const result = await connectArca(
  { environment: "homologacion" },
  { appOrigin: "https://billing.example.org" },
);
if (result.status === "connected") {
  // Pass result.request.certificatePem and result.request.privateKeyPem
  // to the trusted local credential store. Never log the result.
}
```

Set the origin in trusted host code. It identifies the key recipient on the
approval screen. An optional AbortSignal closes the browser. The interactive
entry point uses an isolated, nonpersistent browser and a ten-minute timeout.
The desktop IPC and browser launcher restrict calls to the app's top-level
settings page. The launcher opens no listening port. Keep browser debug
logging, tracing, videos and session recording off around real accounts.

For a custom local host, `enroll(context, request, approve)` accepts an isolated
Playwright context and an explicit approval callback. The caller must close
the context and enforce user consent and a timeout. Never run this against a
shared browser profile.

## Failure and recovery

Portal controls can change. A mismatch, missing service, timeout or closed
window stops the flow. Before issuance, the result is `error` or `cancelled`.
After a request might have been submitted, `incomplete` carries the alias,
key and any verified certificate. Check the alias at ARCA before retrying.
A cancellation cannot undo work ARCA has already accepted. Closing the app
without saving or backing up a generated key loses it.

A completed portal interaction does not prove a grant is active. Check the
subsequent authenticated WSFE and optional Padrón results. The helper handles
the holder's own certificate and does not delegate to a third-party CUIT.
See [ARCA's certificate documentation](https://www.arca.gob.ar/ws/documentacion/certificados.asp)
and the [Spanish setup guide](../../apps/landing/guias/certificado-arca/index.html).

## Tests

`pnpm --filter @arca-sdk/portal test` checks the boundary and runs the
Chromium flows when Playwright Chromium is installed. Run the install command
above to enable those tests locally. CI installs Chromium. The fixtures
intercept browser traffic, sign synthetic CSRs and simulate both environments.
They make no changes to ARCA.
