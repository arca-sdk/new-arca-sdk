import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";

export type MenuCategory = Doc<"menuItems">["category"];

export function useMenuCategories() {
  const categoriesQuery = useQuery(convexQuery(api.menu.listCategories, {}));
  const categories = categoriesQuery.data;
  const active = categories?.filter((category) => !category.archived);
  return { categories, active, categoriesQuery };
}

/** Follow the first available category until the user picks one. */
export function useNewItemCategory() {
  const { active, categoriesQuery } = useMenuCategories();
  const [selected, setCategory] = useState<MenuCategory>();
  const labels = new Map(active?.map(({ value, label }) => [value, label]));
  const category =
    selected && labels.has(selected) ? selected : active?.[0]?.value ?? null;
  return { category, setCategory, labels, loading: !active, categoriesQuery };
}

export function MenuCategorySelect({
  value,
  onChange,
  ariaLabel = "Categoría",
}: {
  value: MenuCategory | null;
  onChange: (value: MenuCategory) => void;
  ariaLabel?: string;
}) {
  const { categories, active } = useMenuCategories();
  const label = categories?.find((c) => c.value === value)?.label;
  return (
    <Select<MenuCategory>
      items={active}
      value={value}
      disabled={!active?.length}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger className="w-full min-w-0" aria-label={ariaLabel}>
        <SelectValue className="min-w-0">
          <span className="truncate" title={label}>
            {label ?? (categories ? "Sin categorías activas" : "Cargando…")}
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {active?.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            <span className="whitespace-normal wrap-anywhere">
              {item.label}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
