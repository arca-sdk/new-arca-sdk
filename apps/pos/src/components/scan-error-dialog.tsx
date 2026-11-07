import { useRef } from "react";
import { ScanBarcode } from "lucide-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@arca-sdk/ui/components/alert-dialog";
import { Kbd } from "@arca-sdk/ui/components/kbd";
import { CART_HOTKEYS, useHotkeyLabel } from "@arca-sdk/ui/lib/hotkeys";

/**
 * Scans that did not reach the ticket (a code missing from the catalog, a
 * lookup without connection, a scan read outside the scan field), held on
 * screen until the cashier closes them: the red line under the scan field
 * goes unseen by a cashier who keeps scanning without looking, and the
 * item leaves in the bag uncharged.
 *
 * A scanner types the code and then Enter, so Enter must not close it, or
 * the next item read would dismiss it unseen. Focus starts on the dialog
 * itself, Enter does nothing anywhere in it, and only Esc (a key no
 * scanner sends) or the button, by mouse or touch, closes it. The register
 * takes no scan while it is open; `ignoredScans` counts the ones read
 * meanwhile, so the cashier knows to scan those items again.
 */
export function ScanErrorDialog({
  open,
  failures,
  lookupFailed,
  ignoredScans,
  onClose,
}: {
  open: boolean;
  /** Why each scan did not go in, oldest first. */
  failures: readonly string[];
  /**
   * Whether the lookup failed for one of them (not in the catalog, no
   * connection): only that one may need the search or the manual item. A
   * scan read outside the scan field says itself to scan it again.
   */
  lookupFailed: boolean;
  ignoredScans: number;
  onClose: () => void;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  const searchLabel = useHotkeyLabel(CART_HOTKEYS.search);
  const customLabel = useHotkeyLabel(CART_HOTKEYS.customItem);
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <AlertDialogContent
        ref={popupRef}
        initialFocus={popupRef}
        // Not even on the button, if Tab took the focus there. Only the
        // default action is stopped: the scanner hook still sees the key.
        onKeyDownCapture={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogMedia className="bg-destructive/10 text-destructive">
            <ScanBarcode />
          </AlertDialogMedia>
          <AlertDialogTitle>
            {failures.length === 1
              ? "Un producto no se agregó al ticket"
              : `${failures.length} productos no se agregaron al ticket`}
          </AlertDialogTitle>
          <AlertDialogDescription render={<div />}>
            <ul className="flex flex-col gap-1 font-medium text-destructive">
              {failures.map((failure, index) => (
                <li key={index} className="break-words">
                  {failure}
                </li>
              ))}
            </ul>
            {lookupFailed && (
              <p className="mt-2">
                Cerrá este aviso y, si hay que cobrarlo, buscalo por nombre (
                {searchLabel}) o cargalo como ítem manual ({customLabel}).
              </p>
            )}
            {ignoredScans > 0 && (
              <p className="mt-2 font-medium text-destructive">
                {ignoredScans === 1
                  ? "Con este aviso abierto se escaneó 1 producto más, que tampoco se agregó: escanealo de nuevo."
                  : `Con este aviso abierto se escanearon ${ignoredScans} productos más, que tampoco se agregaron: escanealos de nuevo.`}
              </p>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel variant="default">
            Entendido
            <Kbd>Esc</Kbd>
          </AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
