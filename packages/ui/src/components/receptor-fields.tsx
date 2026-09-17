import { Input } from "./input.tsx"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select.tsx"

/** A CondicionIVAReceptorId option valid for Factura A. */
export interface ReceptorCondition {
  id: number
  label: string
}

/**
 * The class-dependent receiver fields of a ticket: Factura A requires the
 * receptor's CUIT plus an A-compatible IVA condition; Factura B optionally
 * takes a DNI or CUIT; any other class needs nothing (renders null).
 *
 * Prop-driven on purpose: the condition catalog and any validation come from
 * the app, so this component stays free of @arca-sdk/core's invoice logic.
 */
export interface ReceptorFieldsProps {
  /** "A"/"ALEY" and "B" render fields; anything else renders nothing. */
  invoiceClass: string
  /** Factura A: the receptor CUIT as typed. */
  receptorCuit: string
  onReceptorCuitChange: (value: string) => void
  /** Factura A: marks the CUIT input invalid (e.g. typed but not 11 digits). */
  receptorCuitInvalid?: boolean
  /** Factura A: valid receptor IVA conditions (ids + labels). */
  receptorConditions: readonly ReceptorCondition[]
  /** Factura A: the selected condition id, stringified. */
  receptorCondicionIVAId: string
  onReceptorCondicionIVAIdChange: (value: string) => void
  /** Factura B: the optional DNI/CUIT as typed. */
  receptorDoc: string
  onReceptorDocChange: (value: string) => void
}

function ReceptorFields({
  invoiceClass,
  receptorCuit,
  onReceptorCuitChange,
  receptorCuitInvalid = false,
  receptorConditions,
  receptorCondicionIVAId,
  onReceptorCondicionIVAIdChange,
  receptorDoc,
  onReceptorDocChange,
}: ReceptorFieldsProps) {
  // "ALEY" (Factura A con leyenda, RG 5477) shares the class-A receiver rules.
  if (invoiceClass === "A" || invoiceClass === "ALEY") {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Input
          inputMode="numeric"
          autoComplete="off"
          placeholder="CUIT del receptor (obligatorio)"
          aria-label="CUIT del receptor"
          value={receptorCuit}
          onChange={(event) => onReceptorCuitChange(event.target.value)}
          aria-invalid={receptorCuitInvalid}
        />
        <Select
          items={receptorConditions.map((c) => ({
            label: c.label,
            value: String(c.id),
          }))}
          value={receptorCondicionIVAId}
          onValueChange={(value) =>
            onReceptorCondicionIVAIdChange(value as string)
          }
        >
          <SelectTrigger
            className="w-full"
            aria-label="Condición de IVA del receptor"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {receptorConditions.map((c) => (
              <SelectItem key={c.id} value={String(c.id)}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    )
  }

  if (invoiceClass === "B") {
    return (
      <Input
        inputMode="numeric"
        autoComplete="off"
        placeholder="DNI o CUIT del receptor (opcional)"
        aria-label="Documento del receptor"
        value={receptorDoc}
        onChange={(event) => onReceptorDocChange(event.target.value)}
        className="sm:max-w-xs"
      />
    )
  }

  return null
}

export { ReceptorFields }
