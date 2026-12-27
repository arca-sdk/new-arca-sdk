import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Eye, Printer } from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@arca-sdk/ui/components/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import type { BuildTicket, PaperWidth, ThermalTicket } from "../lib/receipt";
import { printRaw } from "../lib/thermal-printer";
import { TicketPreview } from "./ticket-preview";

const WIDTH_STORAGE_KEY = "thermal-paper-width";
/** A browser that rejects writes still keeps the selection for this tab. */
let unsavedWidth: PaperWidth | undefined;

const widthItems = [
  { label: "80 mm", value: "80" },
  { label: "58 mm", value: "58" },
];

type PrintState =
  | { status: "idle" | "printing" | "done" }
  | { status: "error"; message: string };

function storedPaperWidth(): PaperWidth {
  if (unsavedWidth !== undefined) return unsavedWidth;
  if (typeof window === "undefined") return 80;
  try {
    return window.localStorage.getItem(WIDTH_STORAGE_KEY) === "58" ? 58 : 80;
  } catch {
    return 80;
  }
}

/**
 * Sends a ticket to this computer's thermal printer (USB, serial or network,
 * see `PrinterSettingsCard`). Previewing builds the same ticket locally
 * without contacting a printer. The 58/80 mm paper width toggle is
 * per-device (localStorage), shown only where there is room.
 *
 * With `printOnMount` the ticket is sent as soon as the button appears (the
 * "crear e imprimir" flow). That works once a printer has been paired; the
 * first-ever USB or serial print needs the device chooser, which requires a
 * click, so a failed auto-print leaves the button and its error in place for
 * the cashier to retry by hand.
 */
export function PrintTicketButton({
  buildTicket,
  showWidthToggle = false,
  size = "default",
  printOnMount = false,
}: {
  buildTicket: BuildTicket;
  showWidthToggle?: boolean;
  size?: "default" | "sm";
  printOnMount?: boolean;
}) {
  const [paperWidth, setPaperWidth] = useState<PaperWidth>(() =>
    showWidthToggle ? storedPaperWidth() : 80,
  );
  // Plain state rather than useMutation: a mutation started from the mount
  // effect loses its observer when StrictMode replays the effects, leaving
  // the button stuck on "Imprimiendo…" with no error.
  const [state, setState] = useState<PrintState>({ status: "idle" });
  const [preview, setPreview] = useState<ThermalTicket>();

  function showError(error: unknown) {
    setState({
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }

  function onPreviewChange(open: boolean) {
    if (!open) {
      setPreview(undefined);
      return;
    }
    try {
      setPreview(buildTicket(storedPaperWidth()));
      setState({ status: "idle" });
    } catch (error) {
      showError(error);
    }
  }

  async function print(ticket?: ThermalTicket) {
    setState({ status: "printing" });
    try {
      // Print exactly what was previewed, even if the register settings changed.
      await printRaw((ticket ?? buildTicket(storedPaperWidth())).bytes);
      setState({ status: "done" });
      setPreview(undefined);
    } catch (error) {
      showError(error);
    }
  }

  // Fire once per mounted ticket; the ref keeps StrictMode's double effect
  // run from sending the same ticket twice.
  const autoPrint = useEffectEvent(() => void print());
  const autoPrinted = useRef(false);
  useEffect(() => {
    if (!printOnMount || autoPrinted.current) return;
    autoPrinted.current = true;
    autoPrint();
  }, [printOnMount]);

  function onWidthChange(value: string | null) {
    const width: PaperWidth = value === "58" ? 58 : 80;
    setPaperWidth(width);
    try {
      window.localStorage.setItem(WIDTH_STORAGE_KEY, String(width));
      unsavedWidth = undefined;
    } catch {
      unsavedWidth = width;
    }
  }

  const printing = state.status === "printing";
  const error = state.status === "error" && (
    <p role="alert" className="text-xs break-words whitespace-normal text-destructive">
      {state.message}
    </p>
  );
  const printLabel = (
    <>
      <Printer />
      {printing ? "Imprimiendo…" : "Imprimir"}
    </>
  );

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Dialog open={!!preview} onOpenChange={onPreviewChange}>
          <DialogTrigger
            render={<Button type="button" variant="outline" size={size} />}
            disabled={printing}
          >
            <Eye />
            Vista previa
          </DialogTrigger>
          {preview && (
            <DialogContent
              data-ticket-preview=""
              className="max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-lg"
              onKeyDown={(event) => {
                // Keep register and billing shortcuts off the page behind the preview.
                if (event.key === "Escape" || event.key === "Tab") return;
                event.stopPropagation();
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                }
              }}
            >
              <DialogHeader className="mr-6">
                <DialogTitle>Vista previa del comprobante</DialogTitle>
                <DialogDescription>Papel de {preview.paperWidth} mm</DialogDescription>
              </DialogHeader>
              <TicketPreview ticket={preview} />
              <div className="space-y-2">
                {error}
                <DialogFooter>
                  <DialogClose render={<Button type="button" variant="outline" />}>
                    Cerrar
                  </DialogClose>
                  <Button
                    type="button"
                    onClick={() => void print(preview)}
                    disabled={printing}
                  >
                    {printLabel}
                  </Button>
                </DialogFooter>
              </div>
            </DialogContent>
          )}
        </Dialog>
        <Button
          type="button"
          variant="outline"
          size={size}
          onClick={() => void print()}
          disabled={printing}
        >
          {printLabel}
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
      {!preview && error}
    </div>
  );
}
