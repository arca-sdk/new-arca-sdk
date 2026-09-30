import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";

const yesNoItems = [
  { value: "yes", label: "Sí" },
  { value: "no", label: "No" },
];

/**
 * "Aplica desc. global": whether the whole-ticket discount reaches a
 * product (Catálogo) or stacks on a promotion (Promociones). "no" is the
 * opt-out, stored as `globalDiscountApplies: false`.
 */
export function GlobalDiscountSelect({
  value,
  onChange,
  ariaLabel,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
  /** The trigger's id, for a visible label to point at. */
  id?: string;
}) {
  return (
    <Select
      items={yesNoItems}
      value={value}
      onValueChange={(next) => onChange(next as string)}
    >
      <SelectTrigger id={id} className="w-full" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {yesNoItems.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
