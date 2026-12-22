import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { useConvex } from "convex/react";
import { RotateCcw, Search, Undo2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@arca-sdk/ui/components/dialog";
import { Input } from "@arca-sdk/ui/components/input";
import type { BusinessInfo } from "@arca-sdk/print/lib/receipt";
import {
  formatTimestamp,
  localUtcOffsetMinutes,
  shiftIsoDate,
  toIsoDate,
} from "@arca-sdk/core/format";
import { productSalesKey } from "@arca-sdk/core/analytics";
import {
  ReceiptAmount,
  ReceiptStatusBadge,
} from "@arca-sdk/reports/components/receipt-status";
import { ProductSearchPalette } from "#/components/product-search-palette.tsx";
import { ReturnDialog } from "#/components/return-dialog.tsx";
import { UnlinkedReturnDialog } from "#/components/unlinked-return-dialog.tsx";
import { resolveScan, scanLookup } from "#/lib/barcodes";
import type { CatalogIndexState } from "#/lib/catalog-index.ts";
import { mergeReceipts, type Issuer, type Receipt } from "#/lib/receipts.ts";
import type { Exchange } from "#/lib/returns.ts";
import { parseTicketLookupCode, parseVoucherNumber } from "#/lib/ticket-code.ts";
import { useScanner } from "#/lib/use-scanner.ts";

/**
 * How far back a product search looks. Past it the sale is still found by
 * the code on its ticket or by its factura's number.
 */
const PRODUCT_SEARCH_DAYS = 90;

/** What the cashier searched, read every way it can be read. */
interface SaleSearch {
  text: string;
  /** The text when it was scanned or typed as a code; not for a product picked by name. */
  code?: string;
  /** Read by the scanner: when it finds a single ticket, its return opens. */
  scanned: boolean;
  /** The code at the foot of a ticket. */
  ticket?: { kind: "invoice" | "sale"; createdAt: number };
  /** A factura's number (only when typed: a scanner reads barcodes). */
  voucher?: { voucherNumber: number; pointOfSale?: number };
  /**
   * The catalog product the text is the code of: undefined while it is
   * looked up, null when it names none.
   */
  product?: { key: string; name: string } | null;
  /** Grows per search, so the same code scanned again opens again. */
  seq: number;
  /** The register's day when it was searched: a product's sales are searched back from it. */
  today: string;
}

/** The return dialog over the search, with the product that found the ticket. */
interface Returning {
  receipt: Receipt;
  markProduct?: string;
  /** The code that named the product, when a code did (see ReturnDialog). */
  markCode?: string;
}

/**
 * The register's Devolución (F8): finds the sale a customer brings
 * something back from, however old, without browsing the history. One
 * field takes the code printed at the foot of the ticket (scanned), a
 * factura's number ("123", "0001-00000123"), or a product's code, which
 * lists the latest tickets that sold it and still have some of it to give
 * back; Por nombre finds the product by name. Each ticket found opens its
 * return (see ReturnDialog), where the cashier gives it back or exchanges
 * it; a scan that finds a single ticket opens it at once. When the sale
 * cannot be found, an admin may give the goods back without it, at
 * today's price or less (see UnlinkedReturnDialog).
 */
export function FindSaleDialog({
  open,
  onOpenChange,
  business,
  issuer,
  catalog,
  canReturnWithoutSale,
  onExchange,
  returnFocusTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  business: BusinessInfo;
  issuer: Issuer | undefined;
  /** The register's catalog copy, which a product's code is resolved against. */
  catalog: CatalogIndexState;
  /** Whether the user may give goods back without their sale (an admin). */
  canReturnWithoutSale: boolean;
  /** Takes a ticket's returned units to the register as an exchange; undefined offers none. */
  onExchange?: (exchange: Exchange) => void;
  returnFocusTo: React.RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="top-[10%] max-h-[80dvh] -translate-y-0 gap-3 overflow-y-auto sm:max-w-2xl"
        finalFocus={returnFocusTo}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RotateCcw className="size-4" />
            Devolución
          </DialogTitle>
          <DialogDescription>
            Escaneá el código del ticket o el producto que trae el cliente, o
            escribí el número de la factura.
          </DialogDescription>
        </DialogHeader>
        <FindSaleSearch
          business={business}
          issuer={issuer}
          catalog={catalog}
          canReturnWithoutSale={canReturnWithoutSale}
          onExchange={onExchange}
        />
      </DialogContent>
    </Dialog>
  );
}

/** The dialog's body, mounted while it is open: the field, the results and the return over them. */
function FindSaleSearch({
  business,
  issuer,
  catalog,
  canReturnWithoutSale,
  onExchange,
}: {
  business: BusinessInfo;
  issuer: Issuer | undefined;
  catalog: CatalogIndexState;
  canReturnWithoutSale: boolean;
  onExchange?: (exchange: Exchange) => void;
}) {
  const convex = useConvex();
  const { data: templates } = useQuery(
    convexQuery(api.settings.getScaleTemplates, {}),
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [search, setSearch] = useState<SaleSearch | undefined>();
  const [returning, setReturning] = useState<Returning | undefined>();
  const [paletteOpen, setPaletteOpen] = useState(false);
  /** Whether the return without its sale is open. */
  const [unlinkedOpen, setUnlinkedOpen] = useState(false);
  /** Where each further page of a product search starts (see findTicketsWithProduct). */
  const [olderPages, setOlderPages] = useState<SearchCursor[]>([]);
  const searchSeq = useRef(0);
  /** The search whose single ticket was opened, so it opens once. */
  const openedFor = useRef(0);

  /**
   * The catalog product `code` is the code of, resolved like a scan on the
   * register: in its catalog copy, or on the server while the copy loads.
   */
  async function resolveProduct(code: string) {
    const { barcodes } = scanLookup(code, templates ?? []);
    const products = catalog.products;
    const found = products
      ? barcodes.flatMap((barcode) => products.get(barcode) ?? [])
      : await convex.query(api.products.productsByBarcodes, { barcodes });
    const resolved = resolveScan(code, templates ?? [], found);
    return resolved
      ? { key: resolved.product.barcode, name: resolved.product.name }
      : null;
  }

  function submit(raw: string, scanned: boolean) {
    const query = raw.trim();
    if (!query) return;
    const seq = (searchSeq.current += 1);
    const ticket = parseTicketLookupCode(query);
    setOlderPages([]);
    setSearch({
      text: query,
      code: query,
      scanned,
      ticket,
      voucher: ticket || scanned ? undefined : parseVoucherNumber(query),
      product: ticket ? null : undefined,
      seq,
      today: toIsoDate(Date.now()),
    });
    if (ticket) return;
    void resolveProduct(query)
      .catch(() => null)
      .then((product) =>
        setSearch((current) =>
          current?.seq === seq ? { ...current, product } : current,
        ),
      );
  }

  /** A product picked by name: its sales, as if its code had been typed. */
  function searchProduct(product: { key: string; name: string }) {
    setOlderPages([]);
    setSearch({
      text: product.name,
      scanned: false,
      product,
      seq: (searchSeq.current += 1),
      today: toIsoDate(Date.now()),
    });
  }

  // The dialog takes the scans while it is open (the return over it takes
  // them while that is open): a ticket's code or a product's. The search by
  // name has no scanner of its own, so a scan there closes it and searches.
  useScanner((code) => {
    setPaletteOpen(false);
    setText("");
    submit(code, true);
  });

  /**
   * A scan that found exactly one ticket to give back opens it; not when
   * the search stopped before the end (`complete` false), where there may
   * be more.
   */
  function openIfSingle(
    receipts: readonly Receipt[],
    complete: boolean,
    markProduct?: string,
  ) {
    if (!search?.scanned || openedFor.current === search.seq) return;
    openedFor.current = search.seq;
    const only = complete && receipts.length === 1 ? receipts[0] : undefined;
    if (only?.returnable) {
      setReturning({ receipt: only, markProduct, markCode: search.code });
    }
  }

  const product = search?.product ?? undefined;

  return (
    <div className="flex flex-col gap-4 text-sm">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          submit(text, false);
        }}
      >
        <Input
          ref={inputRef}
          autoFocus
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Código del ticket o del producto, o número de factura"
          autoComplete="off"
          aria-label="Buscar la venta"
          className="h-10 text-base"
        />
        <Button type="submit" size="lg" className="h-10">
          Buscar
        </Button>
        <Button
          type="button"
          size="lg"
          variant="outline"
          className="h-10"
          onClick={() => setPaletteOpen(true)}
        >
          <Search />
          Por nombre
        </Button>
      </form>

      {search?.ticket && (
        <TicketResults
          // Per search, so a second scan of a ticket opens it again.
          key={search.seq}
          ticket={search.ticket}
          business={business}
          onLoaded={(receipts) => openIfSingle(receipts, true)}
          onOpen={(receipt) => setReturning({ receipt })}
        />
      )}

      {search?.voucher && (
        <VoucherResults
          key={search.seq}
          voucher={search.voucher}
          business={business}
          onOpen={(receipt) => setReturning({ receipt })}
        />
      )}

      {search && !search.ticket && search.product === undefined && (
        <p className="text-muted-foreground">Buscando el producto…</p>
      )}
      {search && !search.ticket && search.product === null && !search.voucher && (
        <p className="text-muted-foreground">
          Ningún producto del catálogo tiene el código «{search.text}». Para
          buscarlo por nombre, usá <span className="font-medium">Por nombre</span>.
        </p>
      )}
      {product && search && (
        <section className="flex flex-col gap-2">
          <h3 className="font-medium">
            Ventas de {product.name}{" "}
            <span className="font-normal text-muted-foreground">
              · últimos {PRODUCT_SEARCH_DAYS} días
            </span>
          </h3>
          {[{ day: search.today }, ...olderPages].map((start, index, pages) => (
            <ProductResultsPage
              // Keyed by search too, so a new search starts from today.
              key={`${search.seq}:${start.day}:${start.before}`}
              searchSeq={search.seq}
              productKey={product.key}
              fromDay={shiftIsoDate(search.today, -PRODUCT_SEARCH_DAYS)}
              start={start}
              business={business}
              first={index === 0}
              last={index === pages.length - 1}
              onLoaded={
                index === 0
                  ? (receipts, complete) =>
                      openIfSingle(receipts, complete, product.key)
                  : undefined
              }
              onMore={(next) => setOlderPages((pages) => [...pages, next])}
              onOpen={(receipt) =>
                setReturning({
                  receipt,
                  markProduct: product.key,
                  markCode: search.code,
                })
              }
            />
          ))}
        </section>
      )}

      <section className="flex flex-col gap-1 border-t pt-3">
        {canReturnWithoutSale ? (
          <>
            <Button
              variant="outline"
              className="self-start"
              onClick={() => setUnlinkedOpen(true)}
            >
              Devolver sin comprobante
            </Button>
            <p className="text-xs text-muted-foreground">
              Si la venta no aparece: se devuelve al precio de hoy, o a uno
              menor.
            </p>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">
            ¿No aparece la venta? Una devolución sin comprobante la hace un
            administrador.
          </p>
        )}
      </section>

      <ProductSearchPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        catalog={catalog}
        onPick={(entry) => {
          setPaletteOpen(false);
          searchProduct({ key: entry.barcode, name: entry.name });
        }}
        returnFocusTo={inputRef}
      />

      {canReturnWithoutSale && (
        <UnlinkedReturnDialog
          open={unlinkedOpen}
          onOpenChange={setUnlinkedOpen}
          business={business}
          issuer={issuer}
          catalog={catalog}
          // The product searched, if it was one, starts on the return: by
          // the code that named it when one did, since a scale label
          // carries its own package's price, not the article's.
          initialCode={product ? (search?.code ?? product.key) : undefined}
          onExchange={onExchange}
        />
      )}

      <ReturnDialog
        receipt={returning?.receipt}
        markProduct={returning?.markProduct}
        markCode={returning?.markCode}
        business={business}
        issuer={issuer}
        onOpenChange={(open) => {
          if (!open) setReturning(undefined);
        }}
        onExchange={onExchange}
      />
    </div>
  );
}

/** The ticket a scanned ticket code names. */
function TicketResults({
  ticket,
  business,
  onLoaded,
  onOpen,
}: {
  ticket: { kind: "invoice" | "sale"; createdAt: number };
  business: BusinessInfo;
  onLoaded: (receipts: Receipt[]) => void;
  onOpen: (receipt: Receipt) => void;
}) {
  const { data, isError } = useQuery(
    convexQuery(api.returns.findTicketByCode, ticket),
  );
  const receipts = data && mergeReceipts(data.invoices, data.sales, business);
  useLoaded(receipts, onLoaded);
  return (
    <FoundGroup
      title="Ticket escaneado"
      receipts={receipts}
      isError={isError}
      empty="No hay un ticket con ese código en este negocio."
      onOpen={onOpen}
    />
  );
}

/** The facturas with a typed number. */
function VoucherResults({
  voucher,
  business,
  onOpen,
}: {
  voucher: { voucherNumber: number; pointOfSale?: number };
  business: BusinessInfo;
  onOpen: (receipt: Receipt) => void;
}) {
  const { data, isError } = useQuery(
    convexQuery(api.returns.findInvoicesByNumber, voucher),
  );
  const receipts = data && mergeReceipts(data.invoices, data.sales, business);
  return (
    <FoundGroup
      title={`Facturas número ${voucher.voucherNumber}`}
      receipts={receipts}
      isError={isError}
      empty="No hay facturas con ese número."
      onOpen={onOpen}
    />
  );
}

/** Where a page of a product search starts: a day, and on it the tickets before `before` (ms). */
interface SearchCursor {
  day: string;
  before?: number;
}

/**
 * One stretch of a product search: the tickets from `start` back that sold
 * it, up to what one query lists, and the button to go further back.
 *
 * Fetched once rather than kept live: the next page starts where this one
 * stopped, and a page that moved under it (a sale, a return meanwhile)
 * would repeat or skip tickets. Once per search (`searchSeq`), and not kept
 * after the dialog closes: searching the same product again, after a sale
 * or a return of it, has to ask again.
 */
function ProductResultsPage({
  searchSeq,
  productKey,
  fromDay,
  start,
  business,
  first,
  last,
  onLoaded,
  onMore,
  onOpen,
}: {
  searchSeq: number;
  productKey: string;
  fromDay: string;
  start: SearchCursor;
  business: BusinessInfo;
  /** The page that starts today; the rest go on from where the one before stopped. */
  first: boolean;
  /** The page with the button to go on, if there is anything older. */
  last: boolean;
  /** With whether the search got to the end of the period (`complete`). */
  onLoaded?: (receipts: Receipt[], complete: boolean) => void;
  onMore: (start: SearchCursor) => void;
  onOpen: (receipt: Receipt) => void;
}) {
  const convex = useConvex();
  const args = {
    key: productKey,
    fromDay,
    start,
    utcOffsetMinutes: localUtcOffsetMinutes(),
  };
  const { data, isError } = useQuery({
    queryKey: ["returns.findTicketsWithProduct", searchSeq, args],
    queryFn: () => convex.query(api.returns.findTicketsWithProduct, args),
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const receipts = data && mergeReceipts(data.invoices, data.sales, business);
  const continueFrom = data?.continueFrom;
  useLoaded(receipts, onLoaded && ((found) => onLoaded(found, !continueFrom)));
  return (
    <>
      <FoundGroup
        receipts={receipts}
        isError={isError}
        empty={
          continueFrom
            ? "Ninguna en estos días: buscá más atrás."
            : first
              ? "No se vendió en ese tiempo, o ya se devolvió todo."
              : "No hay más ventas con unidades por devolver."
        }
        lines={(receipt) =>
          receipt.items
            .filter((item) => productSalesKey(item) === productKey)
            .map((item) => `${item.quantity} × ${item.name}`)
            .join(" · ")
        }
        onOpen={onOpen}
      />
      {last && continueFrom && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => onMore(continueFrom)}
        >
          Buscar más atrás
        </Button>
      )}
    </>
  );
}

/** Calls `onLoaded` once, when the results first arrive (a search is a new mount, see the keys above). */
function useLoaded(
  receipts: Receipt[] | undefined,
  onLoaded: ((receipts: Receipt[]) => void) | undefined,
) {
  const called = useRef(false);
  const loaded = useEffectEvent((found: Receipt[]) => onLoaded?.(found));
  useEffect(() => {
    if (!receipts || called.current) return;
    called.current = true;
    loaded(receipts);
  }, [receipts]);
}

/** A group of tickets found, each with its return. */
function FoundGroup({
  title,
  receipts,
  isError,
  empty,
  lines,
  onOpen,
}: {
  title?: string;
  receipts: Receipt[] | undefined;
  isError: boolean;
  empty: string;
  /** What of the ticket matched the search, under its title. */
  lines?: (receipt: Receipt) => string;
  onOpen: (receipt: Receipt) => void;
}) {
  return (
    <section className="flex flex-col gap-2">
      {title && <h3 className="font-medium">{title}</h3>}
      {isError ? (
        <p className="text-destructive">
          No se pudo buscar. Revisá la conexión y volvé a intentar.
        </p>
      ) : !receipts ? (
        <p className="text-muted-foreground">Buscando…</p>
      ) : receipts.length === 0 ? (
        <p className="text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {receipts.map((receipt) => (
            <li
              key={receipt.key}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {receipt.title}
                  {receipt.voucher && (
                    <span className="ml-2 font-mono text-muted-foreground">
                      {receipt.voucher}
                    </span>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {formatTimestamp(receipt.createdAt)}
                  {receipt.receptor && ` · ${receipt.receptor}`}
                </p>
                {lines && <p className="text-xs">{lines(receipt)}</p>}
              </div>
              <ReceiptStatusBadge status={receipt.status} />
              <ReceiptAmount
                receipt={receipt}
                className="font-semibold tabular-nums"
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!receipt.returnable}
                title={
                  receipt.returnable
                    ? "Devolver o cambiar productos de este ticket"
                    : receipt.status === "pendingInvoice"
                      ? "Tiene la factura pendiente: reintentala desde Últimos tickets antes de devolver."
                      : "Este comprobante no tiene el detalle de sus productos, así que no se puede devolver por producto."
                }
                onClick={() => onOpen(receipt)}
              >
                <Undo2 />
                Devolver o cambiar
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
