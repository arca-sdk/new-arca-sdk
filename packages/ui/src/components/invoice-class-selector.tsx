import { Button } from "./button.tsx"

/**
 * Button-group picker for the invoice class (Factura A/B/C) of a ticket.
 *
 * Prop-driven on purpose: the available classes come from the app (derived
 * from the issuer's IVA condition), so this component stays free of
 * @arca-sdk/core's invoice logic. Renders nothing when there is no real choice
 * (fewer than two classes).
 */
export interface InvoiceClassSelectorProps<C extends string = string> {
  /** Available classes in display order; the app derives them per issuer. */
  classes: readonly C[]
  /** The selected class. */
  value: C
  onChange: (invoiceClass: C) => void
  /** Per-class button text overriding "Factura X" (e.g. the RG 5477 leyenda variant). */
  labels?: Partial<Record<C, string>>
}

function InvoiceClassSelector<C extends string>({
  classes,
  value,
  onChange,
  labels,
}: InvoiceClassSelectorProps<C>) {
  if (classes.length < 2) return null
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-muted-foreground">Comprobante:</span>
      {classes.map((cls) => (
        <Button
          key={cls}
          variant={value === cls ? "default" : "outline"}
          size="sm"
          onClick={() => onChange(cls)}
        >
          {labels?.[cls] ?? `Factura ${cls}`}
        </Button>
      ))}
    </div>
  )
}

export { InvoiceClassSelector }
