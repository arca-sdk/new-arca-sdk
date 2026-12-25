import { useEffect, useRef, useState } from "react";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import type { PaperWidth } from "../lib/receipt";
import { isWebUsbSupported, printRaw } from "../lib/thermal-printer";

const WIDTH_STORAGE_KEY = "thermal-paper-width";

const widthItems = [
  { label: "80 mm", value: "80" },
  { label: "58 mm", value: "58" },
];

type PrintState =
  | { status: "idle" | "printing" | "done" }
  | { status: "error"; message: string };

function storedPaperWidth(): PaperWidth {
  if (typeof window === "undefined") return 80;
  return window.localStorage.getItem(WIDTH_STORAGE_KEY) === "58" ? 58 : 80;
}

/**
 * Sends a ticket to this computer's thermal printer (USB, serial or network,
 * see `PrinterSettingsCard`). `buildTicket` renders the
 * ESC/POS bytes for the chosen paper width (`buildFacturaTicket` or
 * `buildSaleTicket` partially applied). The 58/80 mm paper width toggle is
 * per-device (localStorage), shown only where there is room.
 *
 * With `printOnMount` the ticket is sent as soon as the button appears (the
 * "crear e imprimir" flow). That works once a printer has been paired; the
 * first-ever USB or serial print needs the device chooser, which requires a
 * click, so a failed auto-print leaves the button and its error in place for
 * the cashier to retry by hand.
 *
 * Browsers without WebUSB (Firefox, Safari) get a disabled button with a hint
 * instead of an error, and `printOnMount` is skipped there.
 */
export function PrintTicketButton({
  buildTicket,
  label = "Imprimir comprobante",
  showWidthToggle = false,
  size = "default",
  printOnMount = false,
}: {
  buildTicket: (paperWidth: PaperWidth) => Uint8Array;
  label?: string;
  showWidthToggle?: boolean;
  size?: "default" | "sm";
  printOnMount?: boolean;
}) {
  const [paperWidth, setPaperWidth] = useState<PaperWidth>(storedPaperWidth);
  // Resolved after mount so the server render (no `navigator`) hydrates
  // cleanly; `undefined` keeps the hint from flashing on supported browsers.
  const [usbSupported, setUsbSupported] = useState<boolean>();
  useEffect(() => {
    setUsbSupported(isWebUsbSupported());
  }, []);
  // Plain state rather than useMutation: a mutation started from the mount
  // effect loses its observer when StrictMode replays the effects, leaving
  // the button stuck on "Imprimiendo…" with no error.
  const [state, setState] = useState<PrintState>({ status: "idle" });

  async function print() {
    setState({ status: "printing" });
    try {
      // Read the width from storage at print time rather than from
      // `paperWidth`: buttons without the toggle (history rows) keep the
      // width they mounted with, and this is what lets them follow the
      // selection made in the form's toggle.
      await printRaw(buildTicket(storedPaperWidth()));
      setState({ status: "done" });
    } catch (error) {
      setState({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Fire once per mounted ticket; the ref keeps StrictMode's double effect
  // run from sending the same ticket twice.
  const autoPrinted = useRef(false);
  useEffect(() => {
    if (!printOnMount || !isWebUsbSupported() || autoPrinted.current) return;
    autoPrinted.current = true;
    void print();
    // The ticket is fixed for the lifetime of this button, so the print only
    // has to run once on mount.
  }, [printOnMount]);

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
          onClick={() => void print()}
          disabled={usbSupported !== true || state.status === "printing"}
        >
          {state.status === "printing" ? "Imprimiendo…" : label}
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
      {usbSupported === false ? (
        <p className="text-xs text-muted-foreground">
          La impresión por USB requiere Chrome o Edge (sobre HTTPS o localhost).
        </p>
      ) : state.status === "error" ? (
        <p className="text-xs text-destructive">{state.message}</p>
      ) : null}
    </div>
  );
}
