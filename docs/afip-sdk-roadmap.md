# An open-source alternative to AFIP SDK

**First milestone** — A developer can clone this repo, issue a simulated invoice, download its PDF and retry the same sale without duplicating it. A merchant can then connect their own CUIT to ARCA without installing OpenSSL. Neither path needs an AFIP SDK account.

## What the comparison covers

On 2026-12-27 I indexed the [public sitemap](https://afipsdk.com/sitemap-0.xml) and analyzed all 969 documentation URLs, including 35 redirect pages, plus 147 blog articles. The documentation routes cover [web services](https://afipsdk.com/docs/web-services/), [automations](https://afipsdk.com/docs/automations/introduction/), [Factura SDK](https://afipsdk.com/docs/facturasdk/), [PDFs](https://afipsdk.com/docs/pdfs/introduction/) and [agent integrations](https://afipsdk.com/docs/agent-setup/). I grouped the examples by task and checked the certificate flow against ARCA's own manuals. This is a comparison of documented behavior and repository code. It excludes private dashboards and live tests of the vendor's services.

The [catalog](https://afipsdk.com/docs/web-services/catalogo/) contains 51 service entries and 653 method pages. All 22 [WSFE method names](https://afipsdk.com/docs/web-services/catalogo/wsfe/) matched the methods on our [WsfeClient](../packages/core/src/wsfe/client.ts). That establishes operation coverage only. Each invoice type still needs the right input rules, presentation and recovery behavior.

Our [TypeScript SDK](../packages/core/README.md) already signs WSAA requests locally, caches access tickets and calls ARCA directly. It includes single and batch [Padrón lookups](../packages/core/src/padron.ts), [reconciliation after a lost response](../packages/core/src/wsfe/emission.ts) and [coordination across retries](../packages/core/src/wsfe/claim.ts). The apps already implement sales, credit notes, receipt history, QR printing and reports. Keep the core usable independently of the apps' Clerk and Convex setup.

## What actually happens with CUIT and Clave Fiscal

AFIP SDK publishes an [MIT-licensed JavaScript client](https://github.com/AfipSDK/afip.js). Its [CreateAutomation implementation](https://github.com/AfipSDK/afip.js/blob/master/src/Afip.js#L272-L317) posts a job to the vendor and polls for the result. The [automation API](https://afipsdk.com/docs/automations/integrations/api/) exposes that same behavior. The implementation behind that endpoint is opaque. [Login, CAPTCHA and timeout errors](https://afipsdk.com/docs/automations/common-errors/) are consistent with portal automation. They do not establish the use of agents or any particular browser library.

There are two different products to compare.

- [Create production certificate](https://afipsdk.com/docs/automations/create-cert-prod/) takes the login CUIT, represented CUIT, password and alias. A [stored credential](https://afipsdk.com/docs/automations/credentials/) can supply the password. The job returns both PEMs. [Authorizing a service](https://afipsdk.com/docs/automations/auth-web-service-prod/) is a separate job for each service. [Testing](https://afipsdk.com/docs/automations/create-cert-dev/) has a separate flow.
- [Factura SDK](https://afipsdk.com/docs/facturasdk/certificates/) can create and authorize the certificate together, keep the key and return an ID and metadata. It supports renewal, issuer assignment and delegation. Its [issuer verification](https://afipsdk.com/docs/facturasdk/issuers/) can issue a real $1 invoice and offsetting credit note in production. Keep our connection check read-only.

[ARCA's WSAA documentation](https://www.arca.gob.ar/ws/documentacion/wsaa.asp) starts authentication with an existing certificate. The documented enrollment path uses the web portal. I found no public password-to-certificate or OAuth enrollment endpoint there. ARCA signs a [request containing a public key](https://www.arca.gob.ar/ws/WSASS/html/generarcsr.html). The requester creates and retains the private key. Losing it requires a new request. [ARCA calls the Clave Fiscal personal and nontransferable](https://www.arca.gob.ar/clavefiscal/ayuda/Consejos-de-seguridad.asp).

## How to remove the file handling

**Available in this change.** The [shared form](../packages/settings/src/form.tsx) generates a key and CSR on the device, opens ARCA separately and uses the new key when the user brings back the certificate. The [Spanish walkthrough](../apps/landing/guias/certificado-arca/index.html) covers permissions and recovery. The app server receives the pair for lookup or save and checks that it matches. Only confirmation stores it encrypted. The user still signs in at ARCA, submits the request, authorizes services and returns the certificate.

**Best next experiment for hosted merchants** — Offer [ARCA service delegation](https://www.arca.gob.ar/ws/WSAA/ADMINREL.DelegarWS.pdf) as an opt-in production path. The merchant delegates only the desired service to the operator's CUIT in ARCA. The operator accepts and associates the service with its own certificate for the represented CUIT. The merchant never handles a key. This requires a real operator identity and a decision to take custody of a shared signing key. Verify the business's authority independently of a typed CUIT, bind each grant to a tenant and service, isolate signing, audit access and support revocation. Test that a second tenant cannot claim the same grant. Preserve individual certificates for independent installations.

**Local automation prototype** — The [Playwright helper](../packages/portal/README.md) opens ARCA in an isolated browser, asks the operator to sign in and shows a separate approval screen before issuing a new certificate and requesting access. It can run in POS desktop or in a local launcher for any of the three web apps. The normal website retains the guided fallback. The operator must already have access to the certificate manager or WSASS.

**Hosted POS enrollment.** The [POS endpoint](../apps/pos/src/server/hosted-arca.ts) runs Playwright with serverless Chromium in a Vercel Node.js Function. The administrator approves the requested services and submits their own CUIT and Clave Fiscal for a single sign-in. This entrusts the password to the host during the request. An encrypted recovery copy of the certificate request, private key and issued certificate expires after 24 hours. It excludes the Clave Fiscal. Manual and desktop setup let the operator sign in directly at ARCA.

### What we verified with ARCA

The automated tests use synthetic responses. Supervised live tests covered the following steps.

- **WSFE in homologación and production.** We created certificates, authorized electronic invoicing and queried points of sale. After fixes to the service picker, receipt popup and point-of-sale filter, a second production run completed without intervention after sign-in and approval. It verified the WSFE receipt and found an eligible CAE point.
- **Padrón in production.** WSAA initially denied access for the existing production certificate. With the operator's approval, the helper authorized `ws_sr_constancia_inscripcion` on the same alias and verified the F. 3283/E receipt. WSAA then issued a ticket. The SDK's `getPersona_v2` response matched the holder's CUIT and populated the name, fiscal address and IVA condition in the settings review.
- **Combined enrollment in homologación.** One WSASS session created a certificate, verified both permissions for the same alias and obtained separate WSAA tickets for WSFE and Padrón. The settings lookup kept the WSFE result when Padrón timed out. A longer `getPersona_v3` call returned HTTP 500 with an HTML error page. The unauthenticated `dummy` check and WSDL request also failed. A successful test-environment lookup remains unverified.
- **Invoice issuance in homologación.** WSFE returned 602 for the point-of-sale list before and after approving one ARS 1.00 Factura C to a consumidor final at point 00001. We checked the CAE, expiration, recipient and amount with `FECompConsultar` and verified the latest number with `FECompUltimoAutorizado`. The settings form now allows manual test entry when the test service returns no rows.

Production grants were tested in separate sessions. No production invoice was issued. Invoice issuance was a separate live test and is never part of normal enrollment.

The live issuance runs used the local helper. A protected Vercel preview ran the packaged headless browser against synthetic sign-in, certificate and authorization pages for both environments. Each run submitted one login, created one certificate and verified both permissions.

We also ran the hosted sign-in code locally against ARCA. WSASS showed only the CUIT in its user label. When the name is missing, the helper now uses the name in the portal header only if the adjacent CUIT matches the certificate holder. We verified the signed request and its key locally, then stopped before submission. Full enrollment against ARCA from Vercel remains unverified.

## Recommended build order

| Priority | User outcome | First version and acceptance check |
| --- | --- | --- |
| 1 | Try the SDK without credentials | Ship a local [sandbox](https://afipsdk.com/docs/facturasdk/getting-started/) using the SDK's injected transport. Cover approval, rejection, missing permissions and a dropped response after authorization. Mark every output as simulated, deny outbound ARCA traffic and keep real homologación separate. |
| 2 | Integrate from any language | Provide a self-hostable REST service with OpenAPI, a local persistence option and an example deployment. Start with issuer status, [issue and retrieve an invoice](https://afipsdk.com/docs/facturasdk/invoices/) and an idempotency key scoped to tenant and environment. Replaying the same request returns the same voucher. A changed body with that key must fail. Reconcile an uncertain result before retrying. |
| 3 | Share the invoice after a sale | Add a [PDF renderer](https://afipsdk.com/docs/pdfs/introduction/) for A, B, C and related credit notes. Render from the saved sale snapshot with the existing CAE and QR data. Support download first, then expiring links and opt-in email. Reprinting must never call the issuance endpoint. |
| 4 | Keep billing running | Show certificate expiration and renewal reminders. Report WSFE, Padrón and point-of-sale readiness separately. Use [ARCA's renewal flow](https://www.arca.gob.ar/ws/WSAA/WSAA.ObtenerCertificado.pdf) and preserve working credentials until the replacement passes validation. A successful FEDummy only establishes service availability. |
| 5 | Connect stores and automation tools | Add [signed webhooks](https://afipsdk.com/docs/facturasdk/webhooks/) with stable event IDs, retries, replay and delivery logs. Start with an [n8n example](https://afipsdk.com/docs/facturasdk/integrations/n8n/) and generate additional clients from OpenAPI. Add a read-only MCP integration for status and documentation before allowing fiscal actions. |
| 6 | Support bookkeeping | Add [debit notes](https://afipsdk.com/docs/web-services/guias/facturacion/notas-credito-debito/) linked to the original sale, [supplier voucher verification](https://afipsdk.com/docs/web-services/catalogo/wscdc/) and [Libro IVA sales exports](https://afipsdk.com/blog/como-generar-archivos-libro-iva-digital-arca/). Start reconciliation with user-imported files. [Mis Comprobantes](https://afipsdk.com/docs/automations/mis-comprobantes/) covers issued and received documents beyond local history and needs separate access. |

## Where to expand the catalog

Use the existing [WSDL metadata generator](../packages/core/scripts/generate-wsfe-metadata.mjs) as a starting point. Require a service-specific authorization guide, fixtures for success and faults, and a homologación example for each new client. Check eligibility in [ARCA's catalog](https://www.arca.gob.ar/ws/documentacion/catalogo.asp) before promising access.

- After WSCDC, prioritize [export invoices](https://afipsdk.com/docs/web-services/catalogo/wsfex/) for merchants selling abroad. Evaluate [tourism](https://afipsdk.com/docs/web-services/catalogo/wsct/), [item-level invoices](https://afipsdk.com/docs/web-services/catalogo/wsmtxca/) and [MiPyME credit invoice management](https://afipsdk.com/docs/web-services/catalogo/wsfecred/) independently.
- Offer point-of-sale setup guidance alongside our existing WSFE list. [Creating a point](https://afipsdk.com/docs/automations/create-sales-point/) changes the taxpayer's configuration. Keep it explicit and separate from checking connectivity.
- Defer industry-specific transport, agricultural, customs and payroll services until a user needs them. The same applies to portal-only debt, retention and monotributo lookups. Each adds permissions and ongoing maintenance.

For each release, publish a short Spanish task guide, a runnable example with synthetic data and the most common [errors](https://afipsdk.com/docs/web-services/recursos/errores-frecuentes/). Measure success by whether a new developer can reproduce the example from a clean checkout and a merchant can complete setup unaided.
