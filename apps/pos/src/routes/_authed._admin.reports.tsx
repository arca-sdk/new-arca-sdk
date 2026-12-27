import { useEffect, useRef, useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated, useConvex, usePaginatedQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Button, buttonVariants } from "@arca-sdk/ui/components/button";
import { Input } from "@arca-sdk/ui/components/input";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";
import type { BusinessInfo } from "@arca-sdk/print/lib/receipt";
import {
  daysOfCover,
  periodKeysForRange,
  previousRange,
  profitOf,
  rankProducts,
  summarizeDays,
  type DailyTotals,
  type PeriodSummary,
  type RankedProduct,
  type RankingOrder,
} from "@arca-sdk/core/analytics";
import { paymentMethodLabel } from "@arca-sdk/core/invoice";
import {
  formatCents,
  formatIsoDate,
  formatTimestamp,
  isoDatesBetween,
} from "@arca-sdk/core/format";
import { DailyCloseCard } from "@arca-sdk/reports/components/daily-close-card";
import { QueryError } from "@arca-sdk/reports/components/query-error";
import { ReportPage } from "@arca-sdk/reports/components/report-page";
import { SalesCharts } from "@arca-sdk/reports/components/sales-charts";
import { StatTile } from "@arca-sdk/reports/components/stat-tile";
import { changeLabel } from "@arca-sdk/reports/lib/periods";
import {
  validateProductSearch,
  validateReportSearch,
} from "@arca-sdk/reports/lib/search";
import { resolveScan, scanLookup } from "#/lib/barcodes.ts";
import { requestErrorMessage } from "#/lib/connection.ts";
import { formatMarginPercent } from "#/lib/margin.ts";
import { settingsQueryOptions } from "#/lib/queries";
import { useDebounced } from "#/lib/use-debounced.ts";

/**
 * The range lives in the URL (`/reports?from=2026-09-01&to=2026-09-30`) so
 * a reload or a shared link lands on the same report; no range means the
 * current month to date. So does the product looked up (`&product=` and
 * its barcode), so coming back from its tickets lands on it again.
 */
export const Route = createFileRoute("/_authed/_admin/reports")({
  validateSearch: (search: Record<string, unknown>) => ({
    ...validateReportSearch(search),
    ...validateProductSearch(search),
  }),
  component: ReportsPage,
});

/**
 * Mirrors PRODUCT_SALES_LIMIT in convex/analytics.ts. The daily rows need
 * no such check: the longest range a report accepts (MAX_REPORT_RANGE_DAYS)
 * stays under DAILY_TOTALS_LIMIT, so that read is never cut.
 */
const PRODUCT_LIMIT = 8000;
/** Ranking rows shown before "ver más", and the most ever shown. */
const RANKING_PAGE = 25;
const RANKING_MAX = 200;
/** A product with stock that has not sold in this long is listed as stale. */
const STALE_DAYS = 30;
/** Catalog hits the product lookup lists; a longer term narrows them. */
const LOOKUP_HITS = 8;

function ReportsPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ReportPage
      description="Qué se vendió, cuánto y cuándo, para un período. Los totales salen de las facturas aprobadas y de las ventas sin factura."
      search={search}
      onChange={(range) => navigate({ search: (prev) => ({ ...prev, ...range }) })}
    >
      {({ from, to }) => (
        <Authenticated>
          <Report key={`${from}:${to}`} from={from} to={to} />
        </Authenticated>
      )}
    </ReportPage>
  );
}

function Report({ from, to }: { from: string; to: string }) {
  const previous = previousRange(from, to);
  const settingsQuery = useQuery(settingsQueryOptions);
  const dailyQuery = useQuery(
    convexQuery(api.analytics.listDailyTotals, { fromDay: from, toDay: to }),
  );
  const previousQuery = useQuery(
    convexQuery(api.analytics.listDailyTotals, {
      fromDay: previous.fromDay,
      toDay: previous.toDay,
    }),
  );
  const failed = [settingsQuery, dailyQuery, previousQuery].find(
    (query) => query.isError,
  );
  if (failed) {
    return (
      <QueryError
        message="No se pudo cargar el informe"
        error={failed.error}
        describe={requestErrorMessage}
        onRetry={() => void failed.refetch()}
      />
    );
  }
  const settings = settingsQuery.data;
  const dailyRows = dailyQuery.data;
  const previousRows = previousQuery.data;
  if (!dailyRows || !previousRows || !settings) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }

  const rows = dailyRows as DailyTotals[];
  const days = isoDatesBetween(from, to);
  const summary = summarizeDays(rows);
  const previousSummary = summarizeDays(previousRows as DailyTotals[]);
  const business: BusinessInfo = settings.configured
    ? { name: settings.businessName, address: settings.businessAddress }
    : {};

  return (
    <>
      <Summary
        summary={summary}
        previous={previousSummary}
        previousLabel={`${formatIsoDate(previous.fromDay)} – ${formatIsoDate(previous.toDay)}`}
      />

      <DailyCloseCard
        from={from}
        to={to}
        summary={summary}
        business={business}
        description="Los totales del día por medio de pago, en la impresora térmica, para contar la caja."
        extra={{
          units: summary.units,
          discountCents: summary.discountCents,
          payments: paymentRows(summary),
        }}
      />

      <SalesCharts rows={rows} days={days} summary={summary} />

      <Payments summary={summary} />
      <Ranking from={from} to={to} daysInPeriod={days.length} />
      <ProductLookup from={from} to={to} />
      <StaleStock />
    </>
  );
}

function Summary({
  summary,
  previous,
  previousLabel,
}: {
  summary: PeriodSummary;
  previous: PeriodSummary;
  previousLabel: string;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Ventas"
          value={formatCents(summary.revenueCents)}
          detail={`${formatCents(summary.invoicedCents)} facturado · ${formatCents(summary.salesCents)} sin factura`}
          change={changeLabel(summary.revenueCents, previous.revenueCents)}
        />
        <StatTile
          label="Tickets"
          value={String(summary.tickets)}
          detail={`${summary.units} unidad(es) · ${summary.unitsPerTicket.toFixed(1)} por ticket`}
          change={changeLabel(summary.tickets, previous.tickets)}
        />
        <StatTile
          label="Ticket promedio"
          value={formatCents(summary.averageTicketCents)}
          detail="lo cobrado dividido los tickets"
          change={changeLabel(summary.averageTicketCents, previous.averageTicketCents)}
        />
        <StatTile
          label="Descuentos"
          value={formatCents(summary.discountCents)}
          detail={
            summary.revenueCents + summary.discountCents > 0
              ? `${(
                  (100 * summary.discountCents) /
                  (summary.revenueCents + summary.discountCents)
                ).toFixed(1)}% del precio de lista`
              : "sin ventas"
          }
          change={changeLabel(summary.discountCents, previous.discountCents)}
        />
      </div>
      <ProfitTiles summary={summary} previous={previous} />
      <p className="text-xs text-muted-foreground">
        Variación contra el período anterior de igual duración ({previousLabel}).
      </p>
    </div>
  );
}

/**
 * What the period left: the profit of the sales whose products had a cost
 * loaded when they were sold (each line keeps the cost of that moment, see
 * `unitCostCents` in the schema). Costs are loaded little by little, so the
 * tiles say how much of the sales they speak for; with none, a line says
 * where the cost is loaded instead.
 */
function ProfitTiles({
  summary,
  previous,
}: {
  summary: PeriodSummary;
  previous: PeriodSummary;
}) {
  const profit = profitOf(summary);
  if (!profit) {
    return (
      <p className="text-xs text-muted-foreground">
        Ganancia: ninguna venta del período tiene costo. Cargá el costo de los
        productos en el{" "}
        <Link to="/catalog" className="underline underline-offset-2">
          Catálogo
        </Link>{" "}
        y las ventas que se hagan desde entonces lo guardan.
      </p>
    );
  }
  const previousProfit = profitOf(previous);
  // Under 1 some sale had no cost, so it never rounds up to "el 100%".
  const covered =
    profit.coverage === undefined
      ? undefined
      : `${Math.min(Math.round(profit.coverage * 100), 99)}%`;
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <StatTile
        label="Ganancia"
        value={formatCents(profit.profitCents)}
        detail="lo cobrado menos el costo de lo vendido"
        change={
          previousProfit
            ? changeLabel(profit.profitCents, previousProfit.profitCents)
            : "sin costos en el período anterior"
        }
      />
      <StatTile
        label="Margen"
        value={
          profit.marginPercent === undefined
            ? "–"
            : formatMarginPercent(profit.marginPercent)
        }
        detail="la ganancia sobre lo cobrado"
        change={
          previousProfit?.marginPercent === undefined
            ? "sin costos en el período anterior"
            : `${formatMarginPercent(previousProfit.marginPercent)} en el anterior`
        }
      />
      <StatTile
        label="Costo de lo vendido"
        value={formatCents(summary.costCents)}
        detail={`de ${formatCents(summary.costedRevenueCents)} cobrados`}
        change={
          profit.coverage === 1
            ? "todas las ventas tenían costo"
            : covered === undefined
              ? "parte de las ventas no tenía costo"
              : `el ${covered} de las ventas: el resto no tenía costo`
        }
      />
    </div>
  );
}

/**
 * One labelled row per payment method, plus a "Sin registrar" row for the
 * tickets recorded before the register asked, so the rows always add up to
 * the period's revenue. Shared by the on-screen table and the printed close.
 */
function paymentRows(
  summary: PeriodSummary,
): { label: string; tickets: number; cents: number }[] {
  const recordedCents = summary.payments.reduce((sum, slot) => sum + slot.cents, 0);
  const recordedTickets = summary.payments.reduce(
    (sum, slot) => sum + slot.tickets,
    0,
  );
  const unrecordedCents = summary.revenueCents - recordedCents;
  return [
    ...summary.payments.map((slot) => ({
      label: paymentMethodLabel(slot.method),
      tickets: slot.tickets,
      cents: slot.cents,
    })),
    ...(unrecordedCents !== 0
      ? [
          {
            label: paymentMethodLabel(undefined),
            tickets: summary.tickets - recordedTickets,
            cents: unrecordedCents,
          },
        ]
      : []),
  ];
}

function Payments({ summary }: { summary: PeriodSummary }) {
  const rows = paymentRows(summary);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Medios de pago</CardTitle>
        <CardDescription>
          Cómo pagaron los clientes. Los tickets registrados antes de que la
          caja preguntara el medio de pago figuran como "Sin registrar".
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Sin ventas en el período.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Medio</TableHead>
                <TableHead className="text-right">Tickets</TableHead>
                <TableHead className="text-right">Importe</TableHead>
                <TableHead className="text-right">%</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.label}>
                  <TableCell className="font-medium">{row.label}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.tickets}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatCents(row.cents)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {summary.revenueCents > 0
                      ? `${((100 * row.cents) / summary.revenueCents).toFixed(1)}%`
                      : "–"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function Ranking({
  from,
  to,
  daysInPeriod,
}: {
  from: string;
  to: string;
  daysInPeriod: number;
}) {
  const [by, setBy] = useState<RankingOrder>("revenue");
  const [shown, setShown] = useState(RANKING_PAGE);
  // A partial month can require one live query per day. Wait until
  // the ranking approaches the viewport, then keep it live for this range.
  const card = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    if (active || !card.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setActive(true);
      },
      { rootMargin: "160px" },
    );
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [active]);
  const periods = active ? periodKeysForRange(from, to) : [];
  const periodQueries = useQueries({
    queries: periods.map((period) =>
      convexQuery(api.analytics.listProductSales, { period }),
    ),
  });
  const failedPeriod = periodQueries.find((query) => query.isError);
  const loading = !active || periodQueries.some((query) => query.data === undefined);
  const rows = periodQueries.flatMap((query) => query.data ?? []);
  const truncated = periodQueries.some(
    (query) => (query.data?.length ?? 0) > PRODUCT_LIMIT,
  );
  const ranked = loading ? [] : rankProducts(rows, by);
  const visible = ranked.slice(0, shown);

  // Stock on hand for the rows shown, to turn the pace into days of cover.
  const barcodes = visible.flatMap((row) => (row.barcode ? [row.barcode] : []));
  const { data: products } = useQuery(
    convexQuery(
      api.products.productsByBarcodes,
      barcodes.length > 0 ? { barcodes } : "skip",
    ),
  );
  const stockByBarcode = new Map(
    (products ?? []).map((product) => [product.barcode, product.stockQuantity]),
  );

  return (
    <Card ref={card} onFocusCapture={() => setActive(true)}>
      <CardHeader>
        <CardTitle>Productos más vendidos</CardTitle>
        <CardDescription>
          Ranking del período por importe cobrado, por unidades o por
          ganancia. La ganancia es lo cobrado menos el costo, de las ventas
          hechas con el costo del producto cargado, y debajo va su margen. Con
          stock cargado, los días de stock son las unidades en góndola
          divididas por el ritmo de venta del período.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Ordenar por">
          <Button
            size="sm"
            role="radio"
            aria-checked={by === "revenue"}
            variant={by === "revenue" ? "default" : "outline"}
            onClick={() => setBy("revenue")}
          >
            Por importe
          </Button>
          <Button
            size="sm"
            role="radio"
            aria-checked={by === "units"}
            variant={by === "units" ? "default" : "outline"}
            onClick={() => setBy("units")}
          >
            Por unidades
          </Button>
          <Button
            size="sm"
            role="radio"
            aria-checked={by === "profit"}
            variant={by === "profit" ? "default" : "outline"}
            onClick={() => setBy("profit")}
          >
            Por ganancia
          </Button>
        </div>
        {truncated && (
          <p className="text-sm text-destructive">
            Algún período tiene más de {PRODUCT_LIMIT} productos distintos; el
            ranking no los cuenta a todos.
          </p>
        )}
        {failedPeriod ? (
          <QueryError
            message="No se pudo cargar el informe"
            error={failedPeriod.error}
            describe={requestErrorMessage}
            onRetry={() => void failedPeriod.refetch()}
          />
        ) : loading ? (
          <p className="text-sm text-muted-foreground">Cargando…</p>
        ) : ranked.length === 0 ? (
          <p className="text-sm text-muted-foreground">Sin ventas en el período.</p>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8 text-right">#</TableHead>
                  <TableHead>Producto</TableHead>
                  <TableHead className="text-right">Unidades</TableHead>
                  <TableHead className="text-right">Tickets</TableHead>
                  <TableHead className="text-right">Importe</TableHead>
                  <TableHead className="text-right">%</TableHead>
                  <TableHead className="text-right">Ganancia</TableHead>
                  <TableHead className="text-right">Stock</TableHead>
                  <TableHead className="text-right">Días de stock</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((row, index) => (
                  <RankingRow
                    key={row.key}
                    position={index + 1}
                    row={row}
                    stock={row.barcode ? stockByBarcode.get(row.barcode) : undefined}
                    daysInPeriod={daysInPeriod}
                  />
                ))}
              </TableBody>
            </Table>
            {ranked.length > shown && shown < RANKING_MAX && (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => setShown((count) => Math.min(count + RANKING_PAGE, RANKING_MAX))}
              >
                Ver más ({ranked.length - shown} restantes)
              </Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function RankingRow({
  position,
  row,
  stock,
  daysInPeriod,
}: {
  position: number;
  row: RankedProduct;
  stock: number | undefined;
  daysInPeriod: number;
}) {
  const cover = stock === undefined ? undefined : daysOfCover(stock, row.units, daysInPeriod);
  const profit = profitOf(row);
  return (
    <TableRow>
      <TableCell className="text-right tabular-nums text-muted-foreground">{position}</TableCell>
      <TableCell>
        <span className="font-medium">{row.name}</span>
        {/* Under the name, not beside it: the row needs the width for its
            profit column. */}
        {row.barcode ? (
          <span className="block font-mono text-xs text-muted-foreground">{row.barcode}</span>
        ) : (
          <span className="block text-xs text-muted-foreground">manual</span>
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">{row.units}</TableCell>
      <TableCell className="text-right tabular-nums">{row.tickets}</TableCell>
      <TableCell className="text-right tabular-nums">{formatCents(row.revenueCents)}</TableCell>
      <TableCell className="text-right tabular-nums text-muted-foreground">
        {(row.revenueShare * 100).toFixed(1)}%
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {profit ? (
          <span
            // Part of its sales came before the cost was loaded.
            title={
              profit.coverage !== 1
                ? `Sobre ${formatCents(row.costedRevenueCents)} de ventas con costo`
                : undefined
            }
          >
            {formatCents(profit.profitCents)}
            {profit.marginPercent !== undefined && (
              <span
                className={`block text-xs ${
                  profit.profitCents < 0
                    ? "text-destructive"
                    : "text-muted-foreground"
                }`}
              >
                {formatMarginPercent(profit.marginPercent)}
              </span>
            )}
          </span>
        ) : (
          "–"
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">{stock ?? "–"}</TableCell>
      <TableCell className="text-right tabular-nums">
        {cover === undefined ? "–" : cover < 1 ? "<1" : Math.floor(cover)}
      </TableCell>
    </TableRow>
  );
}

/**
 * Whether a product sold in the period, and on which days: for the one
 * missing from the shelf, which either left through the register or did
 * not. Each day links to its tickets on Comprobantes, filtered by the
 * product, to see which ticket took it and when.
 */
function ProductLookup({ from, to }: { from: string; to: string }) {
  const { product } = Route.useSearch();
  const navigate = Route.useNavigate();
  const pick = (barcode: string | undefined) =>
    navigate({ search: (prev) => ({ ...prev, product: barcode }), replace: true });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Buscar un producto vendido</CardTitle>
        <CardDescription>
          Si falta un producto en la góndola, fijate si se vendió en el
          período: las unidades de cada día, netas de devoluciones, y sus
          comprobantes.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-3">
          {product === undefined ? (
            <ProductPicker onPick={pick} />
          ) : (
            <ProductDays
              barcode={product}
              from={from}
              to={to}
              onClear={() => pick(undefined)}
            />
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * The catalog search of the catalog page, to pick the product to look up.
 * Enter asks the server on the spot, so a scanner's Enter never waits on
 * the search (see resolveTyped).
 */
function ProductPicker({ onPick }: { onPick: (barcode: string) => void }) {
  const convex = useConvex();
  const [filter, setFilter] = useState("");
  /** Why the last Enter could not look the product up. */
  const [lookupError, setLookupError] = useState<unknown>();
  /**
   * Bumped by every Enter, edit of the field, pick from the list and by
   * leaving: only the lookup of the latest Enter, with nothing done since,
   * may pick its product.
   */
  const lookup = useRef(0);
  useEffect(
    () => () => {
      lookup.current += 1;
    },
    [],
  );
  const text = filter.trim();
  const term = useDebounced(text, 250);
  const search = useQuery({
    ...convexQuery(api.products.searchProducts, term === "" ? "skip" : { term }),
    placeholderData: keepPreviousData,
  });
  const { data: scaleTemplates } = useQuery(
    convexQuery(api.settings.getScaleTemplates, {}),
  );
  const hits = search.data;
  const current = term === text && !search.isPlaceholderData ? hits : undefined;

  /**
   * The product `typed` names: the one whose code it is, resolved like the
   * register resolves a scan (another spelling of the code, a scale label
   * → its article); else the first product whose name matches, as listed;
   * else the code itself, under which a product since removed from the
   * catalog still has its sales. Undefined for a name that matches nothing.
   */
  async function resolveTyped(typed: string): Promise<string | undefined> {
    const templates = scaleTemplates ?? [];
    const { barcodes } = scanLookup(typed, templates);
    const found = await convex.query(api.products.productsByBarcodes, { barcodes });
    const scanned = resolveScan(typed, templates, found);
    if (scanned) return scanned.product.barcode;
    const [named] = await convex.query(api.products.searchProducts, { term: typed });
    if (named) return named.barcode;
    // A code: it has a digit and no spaces.
    return /^\S*\d\S*$/.test(typed) ? typed : undefined;
  }

  function pickTyped() {
    if (text === "") return;
    const version = ++lookup.current;
    setLookupError(undefined);
    resolveTyped(text).then(
      (barcode) => {
        // Nothing found: the search under the field says so.
        if (barcode !== undefined && lookup.current === version) onPick(barcode);
      },
      (error: unknown) => {
        if (lookup.current === version) setLookupError(error);
      },
    );
  }

  return (
    <>
      <Input
        placeholder="Nombre o código del producto…"
        aria-label="Producto a buscar"
        className="sm:max-w-xs"
        value={filter}
        onChange={(event) => {
          lookup.current += 1;
          setFilter(event.target.value);
          setLookupError(undefined);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          pickTyped();
        }}
      />
      {search.isError && (
        <QueryError
          message="No se pudo buscar en el catálogo"
          error={search.error}
          describe={requestErrorMessage}
          onRetry={() => void search.refetch()}
        />
      )}
      {lookupError !== undefined && (
        <QueryError
          message="No se pudo buscar el producto"
          error={lookupError}
          describe={requestErrorMessage}
          onRetry={pickTyped}
        />
      )}
      {term !== "" && current?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Ningún producto coincide con «{term}».
        </p>
      )}
      {text !== "" && hits !== undefined && hits.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Producto</TableHead>
              <TableHead className="text-right">Stock</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {hits.slice(0, LOOKUP_HITS).map((product) => (
              <TableRow key={product._id}>
                <TableCell>
                  <span className="font-medium">{product.name}</span>
                  <span className="ml-2 font-mono text-xs text-muted-foreground">
                    {product.barcode}
                  </span>
                </TableCell>
                <TableCell className="text-right">
                  <span className="tabular-nums">{product.stockQuantity ?? "–"}</span>
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      lookup.current += 1;
                      onPick(product.barcode);
                    }}
                  >
                    Ver ventas
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

/** The days of the period a product sold, newest first, each with a link to its tickets. */
function ProductDays({
  barcode,
  from,
  to,
  onClear,
}: {
  barcode: string;
  from: string;
  to: string;
  onClear: () => void;
}) {
  const daysQuery = useQuery(
    convexQuery(api.analytics.listProductDays, {
      key: barcode,
      fromDay: from,
      toDay: to,
    }),
  );
  const { data: products } = useQuery(
    convexQuery(api.products.productsByBarcodes, { barcodes: [barcode] }),
  );
  const product = products?.[0];
  const rows = daysQuery.data ?? [];
  // The catalog's name, else the one it last sold under (a product since
  // removed, or a code typed by hand that matches none).
  const name = product?.name ?? rows.at(-1)?.name;
  const units = rows.reduce((sum, row) => sum + row.units, 0);
  const tickets = rows.reduce((sum, row) => sum + row.tickets, 0);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">
          {name !== undefined && <span className="font-medium">{name}</span>}
          <span className="ml-2 font-mono text-xs text-muted-foreground">
            {barcode}
          </span>
          {product?.stockQuantity !== undefined && (
            <span className="ml-2 text-muted-foreground">
              · Stock {product.stockQuantity}
            </span>
          )}
        </p>
        <Button variant="outline" size="sm" onClick={onClear}>
          Buscar otro
        </Button>
      </div>
      {daysQuery.isError ? (
        <QueryError
          message="No se pudieron cargar las ventas del producto"
          error={daysQuery.error}
          describe={requestErrorMessage}
          onRetry={() => void daysQuery.refetch()}
        />
      ) : daysQuery.data === undefined ? (
        <p className="text-sm text-muted-foreground">Cargando…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {products !== undefined && product === undefined
            ? "Ningún producto del catálogo tiene ese código, y nada se vendió con él en el período."
            : "No se vendió en el período."}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {units} unidad(es) en {tickets} ticket(s), en {rows.length} día(s).
          </p>
          {/* tabular-nums inherits: every column here is numbers. */}
          <div className="tabular-nums">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Día</TableHead>
                  <TableHead className="text-right">Unidades</TableHead>
                  <TableHead className="text-right">Tickets</TableHead>
                  <TableHead className="text-right">Importe</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...rows].reverse().map((row) => (
                  <TableRow key={row.period}>
                    <TableCell>{formatIsoDate(row.period)}</TableCell>
                    <TableCell className="text-right">{row.units}</TableCell>
                    <TableCell className="text-right">{row.tickets}</TableCell>
                    <TableCell className="text-right">
                      {formatCents(row.revenueCents)}
                    </TableCell>
                    <TableCell className="text-right">
                      {/* A link styled as a button: Base UI's Button would
                          announce it as a button. */}
                      <Link
                        to="/history"
                        search={{ date: row.period, product: barcode }}
                        className={buttonVariants({ variant: "outline", size: "sm" })}
                      >
                        Ver comprobantes
                      </Link>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}
    </>
  );
}

function StaleStock() {
  // Fixed at mount: a cutoff recomputed on every render would restart the
  // pagination on every keystroke elsewhere on the page.
  const [before] = useState(() => Date.now() - STALE_DAYS * 86_400_000);
  const { results, status, loadMore } = usePaginatedQuery(
    api.analytics.listStaleStock,
    { before },
    { initialNumItems: 20 },
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Stock sin movimiento</CardTitle>
        <CardDescription>
          Productos con stock que no se vendieron en los últimos {STALE_DAYS}{" "}
          días, del más antiguo al más reciente: plata parada en la góndola.
          Solo cuenta productos que se vendieron alguna vez desde que la caja
          registra la última venta.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {status === "LoadingFirstPage" ? (
          <p className="text-sm text-muted-foreground">Cargando…</p>
        ) : results.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nada parado: todo lo que tiene stock se vendió hace menos de {STALE_DAYS} días.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Producto</TableHead>
                <TableHead className="text-right">Stock</TableHead>
                <TableHead className="text-right">Última venta</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {results.map((product) => (
                <TableRow key={product._id}>
                  <TableCell>
                    <span className="font-medium">{product.name}</span>
                    <span className="ml-2 font-mono text-xs text-muted-foreground">
                      {product.barcode}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {product.stockQuantity}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {product.lastSoldAt === undefined
                      ? "–"
                      : formatTimestamp(product.lastSoldAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {status === "CanLoadMore" && (
          <Button variant="outline" size="sm" className="self-start" onClick={() => loadMore(20)}>
            Ver más
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
