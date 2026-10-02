import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./alert-dialog.tsx"

/**
 * Asks before an editor with unsaved changes is left: "Seguir editando"
 * closes the question and keeps them, "Descartar cambios" calls
 * `onDiscard`.
 */
export function DiscardChangesDialog({
  open,
  onOpenChange,
  itemName,
  onDiscard,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Named in the question, for an item the operator no longer sees. */
  itemName: string
  onDiscard: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>¿Descartar los cambios?</AlertDialogTitle>
          <AlertDialogDescription>
            Los cambios en «{itemName}» todavía no se guardaron.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Seguir editando</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDiscard}>
            Descartar cambios
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
