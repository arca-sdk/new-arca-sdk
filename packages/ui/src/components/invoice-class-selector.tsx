import { Button } from "./button.tsx"

/**
 * Button-group picker for the invoice class (Factura A/B/C) of a ticket.
 *
 * Prop-driven on purpose: the available classes come from the app (derived
 * from the issuer's IVA condition), so this package stays free of any
 * dependency on @arca-sdk/core. Renders nothing when there is no real choice
 * (fewer than two classes).
 */
export interface InvoiceClassSelectorProps<C extends string = string> {
  /** Available classes in display order; the app derives them per issuer. */
  classes: readonly C[]
  /** The selected class. */
  value: C
  onChange: (invoiceClass: C) => void
}

function InvoiceClassSelector<C extends string>({
  classes,
  value,
  onChange,
}: InvoiceClassSelectorProps<C>) {
  if (classes.length < 2) return null
  return (
    <div className="flex items-center gap-2">
      <span className="text-sm text-muted-foreground">Comprobante:</span>
      {classes.map((cls) => (
        <Button
          key={cls}
          variant={value === cls ? "default" : "outline"}
          size="sm"
          onClick={() => onChange(cls)}
        >
          Factura {cls}
        </Button>
      ))}
    </div>
  )
}

export { InvoiceClassSelector }
