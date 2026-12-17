import { useState } from "react";
import { useConvexMutation } from "@convex-dev/react-query";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Ellipsis, Plus, Trash2 } from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@arca-sdk/ui/components/dialog";
import { Field, FieldLabel } from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import { api } from "../../convex/_generated/api";
import type { Floor, Section } from "#/lib/table-layout";

type SectionProps = { floor: Floor; section?: Section };

export function SectionAction({ floor, section }: SectionProps) {
  const [open, setOpen] = useState(false);
  const first = floor.sections.length === 0;
  const label = section ? `Editar sección ${section.name}` : "Crear sección";

  return (
    <>
      <Button
        variant={first ? "default" : "ghost"}
        size={first ? "lg" : section ? "icon" : "icon-lg"}
        className={first ? "mt-3" : section ? "mr-1" : "mt-2"}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {section ? <Ellipsis /> : <Plus className="size-5" />}
        {first && label}
      </Button>
      {open && (
        <SectionDialog floor={floor} section={section} close={() => setOpen(false)} />
      )}
    </>
  );
}

function SectionDialog({ floor, section, close }: SectionProps & { close: () => void }) {
  const navigate = useNavigate();
  const create = useConvexMutation(api.sections.createSection);
  const rename = useConvexMutation(api.sections.renameSection);
  const remove = useConvexMutation(api.sections.deleteSection);
  const [name, setName] = useState(section?.name ?? "");
  const [deleting, setDeleting] = useState(false);
  const inUse = section?.tables.some((table) => table.state !== "available");
  const trimmed = name.trim();
  const duplicate = floor.sections.some(
    (area) => area._id !== section?._id && area.name.toLowerCase() === trimmed.toLowerCase(),
  );
  const save = useMutation({
    mutationFn: async () => {
      if (!section) return create({ name: trimmed });
      if (deleting) {
        await remove({ sectionId: section._id });
        return floor.sections.find((area) => area._id !== section._id)?._id;
      }
      await rename({ sectionId: section._id, name: trimmed });
      return section._id;
    },
    onSuccess: (id) => {
      close();
      // A rename can change which section comes first on the unfiltered floor.
      void navigate({ to: "/", search: { section: id }, replace: true, resetScroll: false });
    },
  });

  const canSubmit = deleting
    ? !inUse
    : trimmed.length > 0 && !duplicate && trimmed !== section?.name;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) close();
      }}
    >
      <DialogContent className="sm:max-w-sm" showCloseButton={!save.isPending}>
        <DialogHeader>
          <DialogTitle className="mr-6 wrap-anywhere">
            {deleting
              ? `¿Eliminar la sección ${section?.name}?`
              : section ? "Editar sección" : "Nueva sección"}
          </DialogTitle>
          {deleting && (
            <DialogDescription>
              Se eliminarán todas sus mesas y borradores. Esta acción no se puede deshacer.
            </DialogDescription>
          )}
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit && !save.isPending) save.mutate();
          }}
        >
          {!deleting && (
            <Field>
              <FieldLabel htmlFor="section-name">Nombre</FieldLabel>
              <Input
                id="section-name"
                placeholder="Planta baja"
                value={name}
                disabled={save.isPending}
                aria-invalid={duplicate}
                onChange={(event) => setName(event.target.value)}
              />
              {duplicate && (
                <p role="alert" className="text-sm text-destructive">
                  Ya existe una sección con ese nombre.
                </p>
              )}
            </Field>
          )}
          {inUse && (
            <p className="text-sm text-muted-foreground">
              No se puede eliminar la sección mientras haya mesas ocupadas o por cobrar.
            </p>
          )}
          {save.isError && (
            <p role="alert" className="text-sm text-destructive">
              No se pudo guardar el cambio. Volvé a intentarlo.
            </p>
          )}
          <DialogFooter className="flex-wrap">
            {section && !deleting && (
              <Button
                type="button"
                className="mr-auto"
                variant="destructive"
                size="icon"
                aria-label="Eliminar sección"
                title="Eliminar sección"
                disabled={inUse || save.isPending}
                onClick={() => {
                  save.reset();
                  setDeleting(true);
                }}
              >
                <Trash2 />
              </Button>
            )}
            <Button type="button" variant="outline" disabled={save.isPending} onClick={close}>
              Cancelar
            </Button>
            <Button
              type="submit"
              variant={deleting ? "destructive" : "default"}
              disabled={!canSubmit || save.isPending}
            >
              {deleting ? "Eliminar sección" : section ? "Renombrar" : "Crear sección"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
