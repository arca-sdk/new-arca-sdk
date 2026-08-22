import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import {
  buildFacturaTicket,
  type BusinessInfo,
  type PaperWidth,
  type PrintableInvoice,
} from "../lib/receipt";
import { printRaw } from "../lib/thermal-printer";

const WIDTH_STORAGE_KEY = "thermal-paper-width";

const widthItems = [
  { label: "80 mm", value: "80" },
  { label: "58 mm", value: "58" },
];

function storedPaperWidth(): PaperWidth {
  if (typeof window === "undefined") return 80;
  return window.localStorage.getItem(WIDTH_STORAGE_KEY) === "58" ? 58 : 80;
}

/**
 * Sends the invoice ticket to a WebUSB thermal printer. The 58/80 mm paper
 * width toggle is per-device (localStorage), shown only where there is room.
 *
 * With `printOnMount` the ticket is sent as soon as the button appears (the
 * "crear e imprimir" flow). That works once a printer has been paired; the
 * first-ever print needs the browser's device chooser, which requires a
 * click, so a failed auto-print leaves the button and its error in place for
 * the cashier to retry by hand.
 */
export function PrintTicketButton({
  invoice,
  business,
  showWidthToggle = false,
  size = "default",
  printOnMount = false,
}: {
  invoice: PrintableInvoice;
  business: BusinessInfo;
  showWidthToggle?: boolean;
  size?: "default" | "sm";
  printOnMount?: boolean;
}) {
  const [paperWidth, setPaperWidth] = useState<PaperWidth>(storedPaperWidth);

  const mutation = useMutation({
    mutationFn: () =>
      printRaw(buildFacturaTicket(invoice, business, storedPaperWidth())),
  });

  // Fire once per mounted ticket; the ref keeps StrictMode's double effect
  // run from sending the same ticket twice.
  const autoPrinted = useRef(false);
  const { mutate } = mutation;
  useEffect(() => {
    if (!printOnMount || autoPrinted.current) return;
    autoPrinted.current = true;
    mutate();
  }, [printOnMount, mutate]);

  function onWidthChange(value: string | null) {
    const width: PaperWidth = value === "58" ? 58 : 80;
    setPaperWidth(width);
    window.localStorage.setItem(WIDTH_STORAGE_KEY, String(width));
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size={size}
          onClick={() => mutation.mutate()}
          disabled={mutation.isPending}
        >
          {mutation.isPending ? "Imprimiendo…" : "Imprimir comprobante"}
        </Button>
        {showWidthToggle ? (
          <Select
            items={widthItems}
            value={String(paperWidth)}
            onValueChange={onWidthChange}
          >
            <SelectTrigger className="w-24" aria-label="Ancho de papel">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {widthItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>
      {mutation.isError ? (
        <p className="text-xs text-destructive">
          {(mutation.error as Error).message}
        </p>
      ) : null}
    </div>
  );
}
