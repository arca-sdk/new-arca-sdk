import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useConvexMutation } from "@convex-dev/react-query";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import { ArrowDown, ArrowUp, ListOrdered } from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@arca-sdk/ui/components/dialog";
import { Input } from "@arca-sdk/ui/components/input";
import { api } from "../../convex/_generated/api";

type Categories = FunctionReturnType<typeof api.menu.listCategories>;

export function MenuCategoryManager({ categories }: { categories: Categories }) {
  const [draft, setDraft] = useState<Categories | null>(null);
  const [before, setBefore] = useState(categories);
  const save = useMutation({
    mutationFn: useConvexMutation(api.menu.saveCategories),
    onSuccess: () => setDraft(null),
  });

  function change(next: Categories) {
    save.reset();
    setDraft(next);
  }

  function move(index: number, delta: number) {
    if (!draft) return;
    const next = [...draft];
    const to = index + delta;
    [next[index], next[to]] = [next[to], next[index]];
    change(next);
  }

  const error =
    save.error instanceof ConvexError
      ? String(save.error.data)
      : save.error && "No se pudieron guardar las categorías. Intentá de nuevo.";

  return (
    <Dialog
      open={draft !== null}
      onOpenChange={(open) => {
        if (save.isPending) return;
        if (open) {
          setBefore(categories);
          change(categories);
        } else {
          setDraft(null);
        }
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        <ListOrdered /> Gestionar categorías
      </DialogTrigger>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto"
        showCloseButton={!save.isPending}
      >
        <DialogHeader>
          <DialogTitle>Gestionar categorías</DialogTitle>
          <DialogDescription>
            Editá los nombres y usá las flechas para ordenar la carta. Al
            archivar una categoría, sus ítems dejan de ofrecerse en las mesas.
            Podés restaurarla sin perder los pedidos anteriores.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft && !save.isPending) {
              save.mutate({ before, categories: draft });
            }
          }}
        >
          <fieldset
            disabled={save.isPending}
            className="flex max-h-[50dvh] min-w-0 flex-col gap-2 overflow-y-auto p-1"
          >
            {draft?.map((category, index) => {
              const { value, label, archived } = category;
              const update = (fields: Partial<typeof category>) => {
                change(
                  draft.map((c) => (c.value === value ? { ...c, ...fields } : c)),
                );
              };
              return (
                <div key={value} className="flex items-center gap-1">
                  <Input
                    aria-label={`Nombre de la categoría ${index + 1}`}
                    required
                    value={label}
                    onChange={(event) => update({ label: event.target.value })}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Subir ${label}`}
                    title="Subir"
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Bajar ${label}`}
                    title="Bajar"
                    disabled={index === draft.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDown />
                  </Button>
                  <Button
                    type="button"
                    variant={archived ? "secondary" : "outline"}
                    size="sm"
                    aria-label={`${archived ? "Restaurar" : "Archivar"} ${label}`}
                    onClick={() => update({ archived: !archived })}
                  >
                    {archived ? "Restaurar" : "Archivar"}
                  </Button>
                </div>
              );
            })}
          </fieldset>
          {draft?.every((c) => c.archived) && (
            <p className="text-sm text-muted-foreground">
              Sin categorías activas no se podrán agregar ítems a las comandas.
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={save.isPending}
              onClick={() => setDraft(null)}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={save.isPending || draft === before}>
              {save.isPending ? "Guardando…" : "Guardar cambios"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
