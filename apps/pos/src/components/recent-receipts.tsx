import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { ChevronDown, ChevronUp, History } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@arca-sdk/ui/components/dialog";
import { Kbd } from "@arca-sdk/ui/components/kbd";
import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import type { BusinessInfo } from "@arca-sdk/print/lib/receipt";
import {
  formatCents,
  formatTime,
  formatTimestamp,
  toIsoDate,
} from "@arca-sdk/core/format";
import { mergeReceipts } from "#/lib/receipts.ts";
import { ReceiptStatusBadge } from "@arca-sdk/ui/components/receipt-status-badge";
import { ReceiptDetail } from "#/components/receipt-detail.tsx";

/**
 * Mirrors RECENT_LIMIT in convex/invoices.ts (the browser can't import it):
 * how many tickets the dialog lists across both tables.
 */
const RECENT_LIMIT = 10;

/**
 * The register's "Últimos tickets" (F4): the latest few tickets emitted,
 * newest first, each with its total, its items and a reprint button. It is
 * what the cashier opens when a customer comes back for the ticket or asks
 * what they paid, and it deliberately has no sums: the screen faces the
 * customer, and the day's takings stay on the history page.
 *
 * The list is mounted with the dialog, so the register keeps no live
 * subscription to the tables between uses, and every opening starts with
 * every row folded.
 */
export function RecentReceiptsDialog({
  open,
  onOpenChange,
  business,
  returnFocusTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The issuer header a reprint carries (`businessInfo` of the settings). */
  business: BusinessInfo;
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
            <History className="size-4" />
            Últimos tickets
          </DialogTitle>
          <DialogDescription>
            Los últimos {RECENT_LIMIT} comprobantes emitidos en esta caja,
            para reimprimir o ver el total. <Kbd>Esc</Kbd> para volver.
          </DialogDescription>
        </DialogHeader>
        <RecentReceiptsList business={business} />
      </DialogContent>
    </Dialog>
  );
}

function RecentReceiptsList({ business }: { business: BusinessInfo }) {
  const { data: invoices, isError: invoicesError } = useQuery(
    convexQuery(api.invoices.listRecentInvoices, {}),
  );
  const { data: sales, isError: salesError } = useQuery(
    convexQuery(api.sales.listRecentSales, {}),
  );
  const [openKey, setOpenKey] = useState<string | undefined>();

  // A failed query leaves its data undefined for good, so it is told apart
  // from one still loading; otherwise the dialog would say "Cargando…"
  // forever.
  if (invoicesError || salesError) {
    return (
      <p className="text-sm text-destructive">
        No se pudieron cargar los comprobantes. Cerrá y volvé a abrir para
        reintentar.
      </p>
    );
  }
  if (!invoices || !sales) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }
  const receipts = mergeReceipts(invoices, sales, business, RECENT_LIMIT);
  if (receipts.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Todavía no hay comprobantes emitidos.
      </p>
    );
  }
  const today = toIsoDate(Date.now());

  return (
    <ul className="flex flex-col gap-2">
      {receipts.map((receipt) => {
        const expanded = openKey === receipt.key;
        return (
          <li
            key={receipt.key}
            className="flex flex-col gap-2 rounded-lg border p-3"
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {receipt.title}
                  {receipt.voucher && (
                    <span className="ml-2 font-mono text-muted-foreground">
                      {receipt.voucher}
                    </span>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  <ReceiptWhen createdAt={receipt.createdAt} today={today} />
                </p>
              </div>
              <ReceiptStatusBadge status={receipt.status} />
              <p className="text-lg font-semibold tabular-nums">
                {formatCents(receipt.totalCents)}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  setOpenKey((current) =>
                    current === receipt.key ? undefined : receipt.key,
                  )
                }
                aria-expanded={expanded}
              >
                {expanded ? <ChevronUp /> : <ChevronDown />}
                {expanded ? "Ocultar" : "Ver ítems"}
              </Button>
              {receipt.buildTicket && (
                <PrintTicketButton buildTicket={receipt.buildTicket} size="sm" />
              )}
            </div>
            {expanded && <ReceiptDetail receipt={receipt} />}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The time of a ticket, with its day in front when it is not today's: the
 * list has no date filter, so the first ticket of a morning sits next to
 * the last of the night before.
 */
function ReceiptWhen({
  createdAt,
  today,
}: {
  createdAt: number;
  today: string;
}) {
  return (
    <>
      {toIsoDate(createdAt) === today
        ? formatTime(createdAt)
        : formatTimestamp(createdAt)}
    </>
  );
}
