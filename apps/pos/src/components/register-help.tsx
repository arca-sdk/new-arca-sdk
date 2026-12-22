import { CircleHelp } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@arca-sdk/ui/components/dialog";
import { Kbd } from "@arca-sdk/ui/components/kbd";
import { APP_VERSION } from "@arca-sdk/ui/lib/app-update";
import {
  CART_HOTKEYS,
  EDIT_HOTKEYS,
  INVOICE_HOTKEYS,
  useHotkeyLabel,
  type Hotkey,
} from "@arca-sdk/ui/lib/hotkeys";
import type { Department } from "#/lib/departments.ts";

/**
 * The register's cheat sheet (F1). Every instruction that used to sit on the
 * screen lives here, because the screen is turned to the customer: keys,
 * the entry syntax of the scan field, and the shop's department keys.
 */
export function RegisterHelpDialog({
  open,
  onOpenChange,
  invoicingEnabled,
  departments,
  returnFocusTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoicingEnabled: boolean;
  departments: readonly Department[];
  returnFocusTo: React.RefObject<HTMLElement | null>;
}) {
  const firstKey = departments[0]?.key;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" finalFocus={returnFocusTo}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CircleHelp className="size-4" />
            Atajos de la caja
          </DialogTitle>
          <DialogDescription>
            El escáner agrega solo (o quita, con un menos escrito antes) desde
            el campo de código: con una ventana como esta abierta, o con el
            cursor en otro campo, avisa que no se agregó. Todo lo demás se
            hace con estas teclas.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 text-sm">
          <HelpSection title="Ticket">
            <HelpRow keys={["Enter"]}>
              Agregar el código o PLU tipeado en el campo
            </HelpRow>
            <HelpRow keys={["Enter"]}>
              Otra unidad del último producto: su código queda seleccionado en
              el campo, y escribir o escanear lo reemplaza
            </HelpRow>
            <HelpRow hotkeys={[CART_HOTKEYS.search]}>
              Buscar un producto por nombre o código
            </HelpRow>
            <HelpRow hotkeys={[CART_HOTKEYS.customItem]}>
              Ítem manual (fuera del catálogo)
            </HelpRow>
            <HelpRow hotkeys={[CART_HOTKEYS.recentReceipts]}>
              Últimos tickets: reimprimir, ver el total, devolver o cambiar
              productos (en un cambio se cobra solo la diferencia)
            </HelpRow>
            <HelpRow hotkeys={[CART_HOTKEYS.returns]}>
              Devolución: buscar la venta por el código del ticket, el número
              de factura o el producto, aunque sea de otro día
            </HelpRow>
            <HelpRow hotkeys={[EDIT_HOTKEYS.undo]}>Deshacer el último cambio</HelpRow>
            <HelpRow hotkeys={[EDIT_HOTKEYS.redo, EDIT_HOTKEYS.redoAlt]}>
              Rehacer
            </HelpRow>
            <HelpRow keys={["Esc"]}>Limpiar el campo de código</HelpRow>
          </HelpSection>

          <HelpSection title="Cobrar">
            {invoicingEnabled && (
              <>
                <HelpRow hotkeys={[INVOICE_HOTKEYS.createAndPrint]}>
                  Facturar e imprimir
                </HelpRow>
                <HelpRow hotkeys={[INVOICE_HOTKEYS.create]}>
                  Facturar sin imprimir
                </HelpRow>
              </>
            )}
            <HelpRow hotkeys={[INVOICE_HOTKEYS.saleAndPrint]}>
              Ticket e imprimir
            </HelpRow>
            <HelpRow hotkeys={[INVOICE_HOTKEYS.sale]}>
              Ticket sin imprimir
            </HelpRow>
          </HelpSection>

          <HelpSection title="En el campo de código">
            <HelpRow keys={["3*1234"]}>
              Una cantidad adelante multiplica (también antes de escanear)
            </HelpRow>
            <HelpRow keys={["-1234"]}>
              Un menos adelante quita del ticket (también antes de escanear;
              -3*1234 quita tres)
            </HelpRow>
            <HelpRow keys={["/10"]}>
              Descuento global del 10% (la tecla ÷ del numérico); / sola lo
              saca
            </HelpRow>
            {firstKey && (
              <>
                <HelpRow keys={[`${firstKey}1500`]}>
                  Tecla de departamento + precio: ítem rápido sin código
                </HelpRow>
                <HelpRow keys={[`3*${firstKey}1500`]}>
                  Cantidad × ítem rápido
                </HelpRow>
                <HelpRow keys={[`-${firstKey}1500`]}>
                  Quita un ítem rápido de ese precio
                </HelpRow>
              </>
            )}
          </HelpSection>

          {departments.length > 0 && (
            <HelpSection title="Teclas de departamento">
              <p className="text-muted-foreground">
                {departments.map((department, index) => (
                  <span key={department.key}>
                    {index > 0 && " · "}
                    <Kbd>{department.key}</Kbd> {department.name}
                  </span>
                ))}
              </p>
            </HelpSection>
          )}

          <p className="text-xs text-muted-foreground">
            Versión de la caja: {APP_VERSION}. Cuando hay una nueva, un cartel
            arriba del ticket pide actualizar.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function HelpSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** One line of the sheet: the chord(s) on the left, what it does on the right. */
function HelpRow({
  hotkeys = [],
  keys = [],
  children,
}: {
  hotkeys?: readonly Hotkey[];
  keys?: readonly string[];
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span>{children}</span>
      <span className="flex shrink-0 items-center gap-1">
        {hotkeys.map((hotkey, index) => (
          <HotkeyKbd key={index} hotkey={hotkey} />
        ))}
        {keys.map((key) => (
          <Kbd key={key}>{key}</Kbd>
        ))}
      </span>
    </div>
  );
}

function HotkeyKbd({ hotkey }: { hotkey: Hotkey }) {
  return <Kbd>{useHotkeyLabel(hotkey)}</Kbd>;
}
