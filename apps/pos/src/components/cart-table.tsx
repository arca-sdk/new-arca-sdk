import { memo } from "react";
import { Minus, Plus, Trash2 } from "lucide-react";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";
import { cn } from "@arca-sdk/ui/lib/utils";
import {
  discountedLineTotalsCents,
  discountLabel,
  globalDiscountUnits,
  ivaRateLabel,
  listLineTotalCents,
} from "@arca-sdk/core/invoice";
import { formatCents } from "@arca-sdk/core/format";
import type { CartLine } from "#/lib/cart.ts";

/**
 * The ticket as the customer reads it: what, how many, at what price, and
 * what it adds up to. The screen faces both sides of the counter, so the
 * cashier's controls (±1, remove) stay out of sight until the pointer or the
 * keyboard reaches the row, and nothing here explains how to operate the
 * register.
 */
export const CartTable = memo(function CartTable({
  lines,
  promotionNames,
  addedLine,
  addedSeq,
  withIvaRate,
  globalDiscountApplied,
  lastRowRef,
  onQuantityChange,
}: {
  lines: readonly CartLine[];
  /** Promotion names by id, shown next to the rule so the customer sees which lines combine. */
  promotionNames: ReadonlyMap<string, string>;
  /** The row the last add landed on, flashed so the cashier sees it. */
  addedLine: CartLine | undefined;
  /** Grows per add, so a re-scan of the same product plays the flash again. */
  addedSeq: number | undefined;
  /** Whether manual lines show their IVA rate (Responsable Inscripto). */
  withIvaRate: boolean;
  /** Whether a ticket-wide discount is in effect (some lines may not take it all). */
  globalDiscountApplied: boolean;
  /** Attached to the last row so the caller can keep it in view. */
  lastRowRef: React.RefObject<HTMLTableRowElement | null>;
  onQuantityChange: (line: CartLine, quantity: number) => void;
}) {
  // Per row, with the units of one promotion pooled across the ticket.
  const lineTotals = discountedLineTotalsCents(lines);
  const globalUnits = globalDiscountUnits(lines);
  return (
    <Table
      containerClassName="min-h-40 flex-auto overflow-y-auto"
      // Fixed layout: the numeric columns keep their width and the product
      // column takes the rest, so a long name or promotion never pushes the
      // subtotal past the edge of the screen.
      className="table-fixed text-base"
    >
      <TableHeader className="sticky top-0 z-10 bg-background">
        <TableRow className="text-xs uppercase tracking-wide">
          <TableHead className="w-10 pl-4 text-right">#</TableHead>
          <TableHead>Producto</TableHead>
          <TableHead className="w-28 text-center">Cant.</TableHead>
          <TableHead className="w-32 text-right">Precio</TableHead>
          <TableHead className="w-36 text-right">Subtotal</TableHead>
          <TableHead className="w-10" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.map((line, index) => {
          const justAdded = line === addedLine;
          const listCents = listLineTotalCents(line);
          const totalCents = lineTotals[index]!;
          const reached = globalUnits[index]!;
          return (
            // The key changes with each add, so a re-scan of the same
            // product remounts the row and the flash plays again.
            <TableRow
              key={justAdded ? `${line.barcode}#${addedSeq}` : line.barcode}
              ref={index === lines.length - 1 ? lastRowRef : undefined}
              className={cn(
                "group h-12",
                justAdded && "animate-line-added motion-reduce:animate-none",
              )}
            >
              {/* Position on the ticket, so the cashier can point at
                  "line 3" while checking the bag against the screen. */}
              <TableCell className="pl-4 text-right text-sm tabular-nums text-muted-foreground">
                {index + 1}
              </TableCell>
              <TableCell className="font-medium whitespace-normal break-words">
                {line.name}
                {line.custom && (
                  <Badge variant="outline" className="ml-2 h-auto whitespace-normal">
                    Manual
                    {line.ivaRateId !== undefined &&
                      withIvaRate &&
                      ` · IVA ${ivaRateLabel(line.ivaRateId)}`}
                  </Badge>
                )}
                {line.discount && (
                  <Badge
                    variant="secondary"
                    className="ml-2 h-auto whitespace-normal"
                  >
                    {discountLabel(line.discount)}
                    {line.promotionId !== undefined &&
                      promotionNames.has(line.promotionId) &&
                      ` · ${promotionNames.get(line.promotionId)}`}
                  </Badge>
                )}
              </TableCell>
              <TableCell>
                <div className="flex items-center justify-center gap-1">
                  <Button
                    variant="outline"
                    size="icon-xs"
                    className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                    aria-label={`Restar uno de ${line.name}`}
                    onClick={() => onQuantityChange(line, line.quantity - 1)}
                  >
                    <Minus />
                  </Button>
                  <span
                    className={cn(
                      "w-8 text-center tabular-nums",
                      justAdded &&
                        "animate-in zoom-in-150 font-semibold duration-300 motion-reduce:animate-none",
                    )}
                  >
                    {line.quantity}
                  </span>
                  <Button
                    variant="outline"
                    size="icon-xs"
                    className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                    aria-label={`Sumar uno de ${line.name}`}
                    onClick={() => onQuantityChange(line, line.quantity + 1)}
                  >
                    <Plus />
                  </Button>
                </div>
              </TableCell>
              <TableCell className="text-right tabular-nums text-muted-foreground">
                {formatCents(line.unitPriceCents)}
              </TableCell>
              {/* The list price and the charged one sit side by side while
                  they fit and stack when they don't; a price never breaks
                  at its inner space. */}
              <TableCell className="whitespace-normal text-right tabular-nums">
                {totalCents !== listCents && (
                  <>
                    <span className="whitespace-nowrap text-sm text-muted-foreground line-through">
                      {formatCents(listCents)}
                    </span>{" "}
                  </>
                )}
                <span className="whitespace-nowrap">{formatCents(totalCents)}</span>
                {/* The units a promotion that does not stack left at list
                    price still take the discount: 1 of a 2 x $18.000 does. */}
                {globalDiscountApplied && reached < line.quantity && (
                  <span className="block text-xs text-muted-foreground">
                    {reached === 0
                      ? "sin desc. global"
                      : `desc. global en ${reached} u.`}
                  </span>
                )}
              </TableCell>
              <TableCell className="pr-2 text-right">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                  aria-label={`Quitar ${line.name}`}
                  onClick={() => onQuantityChange(line, 0)}
                >
                  <Trash2 />
                </Button>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
});
