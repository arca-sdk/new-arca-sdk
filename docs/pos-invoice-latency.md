# POS invoice latency

The median production invoice spent **2.168 seconds in the server function**
before the browser could send anything to USB. The two ARCA WSFE calls took
1.172 seconds together. Convex accounted for approximately 0.8–0.9 seconds.
Clerk contacted its public-key endpoint on 9 of 149 invoices.

## Production baseline

The sample covers December 18 at 00:00 UTC through the December 25, 2026
measurement at approximately 21:48 UTC. The start is the UTC day boundary
used by Vercel's daily buckets. The figures below are for the POS deployment
before this patch. No new fiscal requests were made to collect them.

| Production server function | Requests | Median | 95th percentile |
| --- | ---: | ---: | ---: |
| Invoice, `createInvoice` | 149 | 2,168 ms | 3,214 ms |
| Non-fiscal ticket, `createSale` | 145 | 514 ms | 923 ms |

All these invocations were warm and returned HTTP 200. The sample measures
server requests across the deployment. It does not identify individual
registers, print selections, cart sizes, or approval outcomes. The ticket
is a useful comparison because it uses the same session, price lookup,
stock, reporting and printer pipeline. It also skips the invoice claim and
attempt writes, so the full difference cannot be attributed to SOAP.

### Where the server waited

- **ARCA WSFE** made exactly two calls per invoice. Together they took a
  median 1,172 ms and a 95th percentile of 1,580 ms. Their combined duration
  exceeded half the measured server time on 127 of the 149 requests.
  Both operations use the same URL, so the metrics cannot label each call
  separately. The SDK first calls `FECompUltimoAutorizado`, persists the
  attempt and then calls `FECAESolicitar`.
- **Network setup** is already included in those WSFE times. Traffic
  entered Vercel in São Paulo (`gru1`) and ran in Northern Virginia
  (`iad1`). The two WSFE connections together spent a median 675 ms in
  TCP and TLS setup. Each TCP connection took about 166 ms. The public
  `FEDummy` check also returned `Connection: Close`, including with an
  explicit keep-alive request. The second connection can resume a TLS
  session and still incur a new connection setup.
- **Convex** received 795 queries and 454 mutations. The per-invoice sum
  had a median of 920 ms. This includes network and service time. The scale
  and promotion queries overlapped. To bound their effect, for each invoice
  subtract at most the longest query from its Convex sum, and cap the upper
  bound at the time left after measured WSFE, WSAA and Clerk traffic. The
  medians of those bounds were 809 and 907 ms. These figures cannot isolate
  database execution from transport time. The longest mutation per invoice
  had a 249 ms median and 571 ms 95th percentile.
- **ARCA authentication (WSAA)** ran on seven invoices. The median login
  cost 728 ms. All seven took over three seconds end to end on the server,
  accounting for seven of the ten requests over that threshold. The existing
  per-tenant memory cache and persistent ticket cache already avoid this
  login on most invoices.
- **Clerk** fetched signing keys on nine invoices, at a median 64 ms when
  present. The server uses the current session token with no template.
  Local session verification still runs. External key fetches cannot explain
  a recurring two-second wait.

These are per-request distributions. Adding their medians would give a
misleading total.

## What changed

For a new catalog invoice with a warm WSAA ticket, the old path took eight
Convex HTTP calls across seven sequential waits. The patch uses **three**
calls, each with a distinct persistence requirement.

1. `sales.claimCart` atomically takes the operation and reads the saved
   ticket or live catalog, plus the encrypted issuer configuration. An
   approved replay returns its invoice and a concurrent claim stops here.
2. After WSFE returns the last number, `invoices.noteOperationAttempt` checks
   the claim and subscription and saves the exact voucher before submission.
3. After ARCA responds, `invoices.recordInvoice` records the result and
   resolves the claim. Approved sales update stock and sales totals in the
   same transaction. Only after the server responds can automatic printing
   begin.

The catalog lookup checks exact barcodes first, expands misses for scale
labels and alternate spellings, and fetches only relevant promotions.
Checkout builds one barcode index. Each distinct product is read once in
the final mutation for costs and stock. Different scale labels for one
article share a stock update and retain separate ledger entries. Independent
product and daily/monthly updates use bounded concurrency. A catalog ticket
uses two Convex calls instead of four. A manual-only ticket uses one.

### Early WSFE connections

The POS enables `preconnectWsfe` on its invoice and credit note client pool.
No server setting is needed. The SDK default remains unchanged for other
applications and for the POS credential setup flow.

For a cart invoice, the server starts the first TLS handshake after session
verification, while Convex claims the cart. The register can hint at one of
the two ARCA environments. No HTTP request goes out until the claim and
validation succeed. Only the endpoint selected by the stored credentials
can receive the lookup. A stale hint, a replay or a failed claim leaves
the speculative connection unused, so the server closes it. Older clients
can omit the hint and connect at lookup time.

The SDK starts one extra HTTPS connection while fetching the last voucher
number. It sends no HTTP headers or body on that connection until the
matching CAE call is made. A different operation or URL, an unavailable
socket, or an unused connection after two seconds discards it. The timer
only limits the idle reservation. The real call never waits for that timer.
Once the POST starts, a lost response still goes through the usual
`FECompConsultar` recovery. There is no transport-level resend. A custom
`fetch` takes precedence.

## Controlled local comparison

Each row uses 25 measured 10-item invoices after two warmups. The timer
starts at entry to the server handler and includes receipt generation
through the first simulated WebUSB `transferOut`. The server function,
validation, encryption, local Convex backend, SDK, SOAP encoding/decoding,
receipt builder and print queue ran real code. The incoming session,
ARCA service and USB device were test substitutes. These timings exclude
the browser round trip, React rendering and physical USB or printer delays.

| Local configuration | Median | 95th percentile | Median saving |
| --- | ---: | ---: | ---: |
| Original | 1,834.6 ms | 1,842.5 ms | — |
| Convex changes alone | 1,516.3 ms | 1,533.3 ms | 318.3 ms |
| Convex changes and early second WSFE connection | 1,184.7 ms | 1,192.6 ms | 649.9 ms |

The fixture used a warm ticket, 10 distinct tracked products, a 10% promotion
on alternating products, and a 5% cart discount. It added 70 ms per Convex
query and 130 ms per mutation to local execution time. A loopback HTTPS
server simulated a 166 ms round trip, 25 ms of work per SOAP call and
connection close after each response. Each invoice yielded the same total
and one simulated authorization. In each configuration the median time from
starting the receipt build through the first mock USB write was under 1 ms.
The fixed delays do not reproduce the production tail. **Production savings
remain unmeasured.**

In a separate Virginia probe, starting the first handshake during the
claim reduced median elapsed time from 1,206 to 1,052 ms. Each variant ran
11 times with two live `FEDummy` health checks and three simulated 150 ms
database waits. No voucher was issued. The gain depends on how much of the
handshake overlaps the real claim.

A separate local run raced six clients on one operation. One obtained the
claim. Replayed writes produced a single invoice and a single ticket. After
overlapping distinct sales, stock, costs, daily figures and monthly figures
agreed for all 518 units across 14 sales.

## São Paulo or Virginia?

**Keep the POS default and Convex together in Virginia. Test only
`createInvoice` in São Paulo after the checkout changes.** The measured
median advantage for the new three-call sequence was 166 ms. Moving all
requests would also slow the database calls for ordinary tickets, which
never contact ARCA.

### Where the traffic went

All 149 invoice requests entered Vercel in São Paulo (`gru1`) and executed
in US East (`iad1`). Production deployment metadata confirmed Convex is
also in `aws-us-east-1`. [Vercel's region codes](https://vercel.com/docs/regions)
distinguish the point of entry from where the function executes.
[Managed Convex regions](https://docs.convex.dev/production/regions) include
Northern Virginia, Central Canada, Ireland and Sydney. There is currently
no South American option in the team's region list.

The public ARCA endpoints point to **Buenos Aires, Argentina**. All 298
production WSFE requests resolved `servicios1.afip.gov.ar` to
[200.1.116.53](https://ipinfo.io/200.1.116.53). All seven WSAA requests
used `wsaa.afip.gov.ar` at [200.1.116.76](https://ipinfo.io/200.1.116.76).
Both addresses belong to [ARCA's network, AS16701](https://bgp.he.net/net/200.1.116.0/24).
Both regions reached the same WSFE address. IP geolocation and timings
support the location of the public service. They cannot identify the
physical facility or the location of ARCA's internal database.

### Regional measurements

On December 25, 2026, four short-lived Vercel Sandboxes ran **21 sequences
per region**. Each sequence mirrored a new invoice with a cached WSAA
ticket, including the early second WSFE connection.

1. Read the production Convex deployment's public timestamp (`/api/query_ts`).
2. Send ARCA's public `FEDummy` SOAP check and open the second TLS connection.
3. Read the timestamp again, send a second `FEDummy` on that connection,
   then read the timestamp once more.

| Median elapsed time | Virginia (`iad1`) | São Paulo (`gru1`) |
| --- | ---: | ---: |
| TCP connection to WSFE, excluding DNS | 167 ms | 30 ms |
| Both WSFE checks with preconnection | 749 ms | 205 ms |
| Three Convex reads together | 67 ms | 452 ms |
| **Complete sequence** | **832 ms** | **666 ms** |
| Complete sequence, 10 back-to-back runs | 801 ms | 644 ms |
| Complete sequence, 5 fresh Node processes | 1,279 ms | 1,083 ms |
| Complete sequence, 4 reopened Convex connections with resumed WSFE TLS | 827 ms | 706 ms |

The [42 timing samples](./pos-invoice-region-samples.csv) include two
additional runs per region after 6.2 seconds idle. The first nine runs per
region used domain allowlists, which gave near-zero TCP times in both
regions. Those TCP cells are blank. The other 12 used default networking,
yielding 24 direct TCP samples per region for the first row.
All 84 health checks returned OK, closed the HTTP connection and negotiated
TLS 1.2. The prepared socket was ready in all 42 sequences. Total times
come from a single elapsed timer. For WSFE, the timer includes the entire
first call and the second call from POST to response. Component medians
can come from different runs, and TCP setup is already included in WSFE.

These probes isolate the route. They used Node 24 in Sandbox and small
public responses. The POS function runs Node 26 and does real Convex writes
and ARCA authorization. No test submitted a voucher or used issuer keys.
The measurements exclude Clerk, business logic, browser travel and USB.
The 166 ms applies only to this network probe. Adding it to the local
simulation savings would overstate what we know about real checkouts.

The browser may also benefit from keeping the request in its entry region.
In a separate check, five GETs to the existing POS `/version` route from
each region took a median 159 ms via `gru1 → iad1` and 50 ms via
`iad1 → iad1`. Those GETs include middleware and server time. They give
context for the extra trip, without measuring what a local `gru1` invoice
handler would save an actual browser.

### Why isolate the invoice function?

On the ten back-to-back runs the three reads together cost an extra 384 ms
from São Paulo, roughly 128 ms per sequential call. Two more serial calls
could erase the regional advantage. The old seven-wait path, a cold WSAA
cache, and invoicing a saved sale have different costs. Check those
separately. An isolated function can also have fewer warm instances.

The default POS Vercel build bundles all server functions into one Nitro
handler. A local build with this temporary `apps/pos/nitro.config.ts`
used [Vercel's per-function regions](https://vercel.com/docs/functions/configuring-functions/region).
Only `createInvoice` received `gru1`. The other 18 named server functions,
including `createSale`, inherited the project default. No routing change
is active in this patch.

```ts
import { createHash } from "node:crypto";

const id = createHash("sha256")
  .update("src/server/functions.ts--createInvoice_createServerFn_handler")
  .digest("hex");

export default {
  vercel: {
    functionRules: { [`/_serverFn/${id}`]: { regions: ["gru1"] } },
  },
};
```

This example depends on TanStack Start's current function ID format. For
a trial, build with `NITRO_PRESET=vercel` and verify the actual server
manifest against `.vercel/output/config.json` and each target's
`.vc-config.json`. Fail the build if the override misses the invoice or
catches another function. Compare both regions on the same patch using
a test issuer, including the three real mutations and the browser response.
Keep the override only if both typical and slow checkouts improve.

## Checking a later deployment

1. Match `createInvoice_createServerFn_handler` and
   `createSale_createServerFn_handler` to the hashed paths in the corresponding
   POS build's server function manifest. Filter Vercel production metrics
   to those POST paths and the relevant deployment.
2. Compare `vercel.function_invocation.function_duration_ms` by request.
   Group `vercel.external_api_request.request_duration_ms` by request ID,
   destination host and path, filtering on the originating function path.
   Sum WSFE durations **within** each original request before taking
   percentiles. With preconnection enabled, outbound spans can overlap.
   Use the total function duration for the comparison. Keep request IDs,
   payloads, cookies, keys and customer data out of reports.
3. Separate WSAA refreshes and compare similar cart sizes. Check the
   three expected Convex writes, one CAE submission, and accurate handling
   of rejected, ambiguous and replayed invoices. The regression cases live
   in `apps/pos/src/server/checkout.test.ts` and
   `packages/core/test/arca-fetch.test.ts`.
4. To measure an actual register, record the checkout action, server
   response end, print effect, and first `USBDevice.transferOut` in the
   browser. Compare reprinting the same saved receipt with issuing it.
   Reprinting exercises the paired device without issuing another invoice.
   Device enumeration, opening, interface claiming and waiting for a
   previous print remain unmeasured on real hardware.

## Other opportunities, in priority order

- Measure the invoice-only São Paulo trial above after verifying the
  three-call checkout in Virginia. Keep tickets near Convex.
- Investigate slow mutations by cart size and WSAA refreshes separately.
  A fixed credential cache or locally guessed next voucher can break
  rotation, tenant isolation or reconciliation. Keep live pricing,
  authorization, attempt persistence and the final commit on the checkout path.
- If hardware measurements show significant time after the server responds,
  isolate device setup and queue contention before holding a USB interface
  open across tickets. The printer already renders the QR code natively.
- Background polling is a separate cost. In a separate snapshot for the same days,
  `/version` handled 3,475 requests and triggered 564 Clerk signing-key
  lookups. Skipping session work on that public GET could save background
  traffic, but may shift a key refresh onto the next authenticated request.
  It is outside the measured checkout path.
