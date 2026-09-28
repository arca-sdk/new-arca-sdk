import * as React from "react"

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
 * Lets an inline editor (a table row turned into inputs) be left like a
 * popup: Escape, or a click anywhere else on the page, cancels it. When no
 * field changed it closes right away and the click goes on to whatever it
 * landed on (another row's pencil, the search). When edits would be lost a
 * dialog asks first, and that click is swallowed so it cannot also open
 * another row or follow a link.
 *
 * Spread `editorProps` on the editor's root element and render
 * `confirmDialog` inside it. The dropdowns and the dialog render in portals,
 * away from the row in the page, so "inside" follows the React tree: a press
 * in them reaches the row like a press in its inputs.
 */
export function useInlineEditor({
  editing,
  dirty,
  busy = false,
  itemName,
  onCancel,
}: {
  /** Whether the editor is open; while closed nothing is listened to. */
  editing: boolean
  /** Whether any field differs from what the editor opened with. */
  dirty: boolean
  /** While saving, the editor stays open whatever is pressed. */
  busy?: boolean
  /** Named in the dialog, for a row the click scrolled out of sight. */
  itemName: string
  onCancel: () => void
}) {
  const [confirming, setConfirming] = React.useState(false)
  /**
   * Whether the press behind the next click started in the editor: one
   * that begins there (selecting an input's text) and ends outside stays.
   */
  const pressedInside = React.useRef(false)
  /** Whether the focus is in the editor, where a keyboard click lands. */
  const focusedInside = React.useRef(false)

  /** Cancels the editor, or opens the dialog; true when it asked. */
  const leave = React.useEffectEvent((): boolean => {
    if (busy || confirming) return false
    if (!dirty) {
      onCancel()
      return false
    }
    setConfirming(true)
    return true
  })

  React.useEffect(() => {
    if (!editing) return
    // The pencil that opened the editor is gone, and the focus with it.
    focusedInside.current = false
    // On window, in the capture phase: ahead of React's own listeners (the
    // app hydrates the whole document), so the row's handlers mark a press
    // or a focus inside after these, and a swallowed click never reaches
    // React. Reset on every focus rather than on blur: a focused button
    // that unmounts (the dialog's) leaves without a blur.
    function onPressStart() {
      pressedInside.current = false
    }
    function onFocusIn() {
      focusedInside.current = false
    }
    // The click, not the press: a press on a scrollbar (the table scrolls
    // sideways to reach Guardar) or a swipe that scrolls a tablet never
    // clicks. A keyboard click (Enter on a link or a button) has no press,
    // detail 0: it lands where the focus is.
    function onClick(event: MouseEvent) {
      const inside =
        event.detail === 0 ? focusedInside.current : pressedInside.current
      if (inside) return
      if (leave()) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      // An Escape an open dropdown used to close itself stays there.
      if (event.key !== "Escape" || event.defaultPrevented) return
      event.preventDefault()
      leave()
    }
    window.addEventListener("pointerdown", onPressStart, true)
    window.addEventListener("focusin", onFocusIn, true)
    window.addEventListener("click", onClick, true)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.removeEventListener("pointerdown", onPressStart, true)
      window.removeEventListener("focusin", onFocusIn, true)
      window.removeEventListener("click", onClick, true)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [editing])

  // React's focus events follow the React tree too, into the portals.
  const editorProps = {
    onPointerDownCapture: () => {
      pressedInside.current = true
    },
    onFocus: () => {
      focusedInside.current = true
    },
  }

  const confirmDialog = (
    <AlertDialog open={confirming} onOpenChange={setConfirming}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>¿Descartar los cambios?</AlertDialogTitle>
          <AlertDialogDescription>
            Los cambios en «{itemName}» todavía no se guardaron.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Seguir editando</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              setConfirming(false)
              onCancel()
            }}
          >
            Descartar cambios
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )

  return { editorProps, confirmDialog }
}
