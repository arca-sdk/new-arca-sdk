/**
 * The register's dialogs a scan can be read under: the help (F1), the
 * manual item (F2), the search (F3) and the latest tickets (F4). Each one
 * covers the ticket, so a line added behind it would go unnoticed until
 * the charge.
 */
export type RegisterDialog = "help" | "customItem" | "search" | "recentReceipts";

/** Where the scanner typed the code. */
export type ScanTarget =
  /** The scan field ("Código de barras"). */
  | "scanField"
  /** Any other text field: the discount, the receiver's CUIT. */
  | "textField"
  /** Not a text field: the page itself, a button, a selector. */
  | "other";

/**
 * Why a scan was refused for where it was read: under a `dialog`, whose
 * own box hides the line under the scan field, or in another text `field`.
 */
export type ScanRefusalCause = "dialog" | "field";

/** What the register does with a scan. */
export type ScanRoute =
  /**
   * An entry, as if typed in the scan field and Enter pressed: what the
   * cashier had typed there before the scan (a `3*`), then the code.
   */
  | { kind: "entry" }
  /** The code alone, with the focus moved to the scan field. */
  | { kind: "code" }
  /** Not added; `message` says where it was read and to scan it again. */
  | { kind: "refused"; cause: ScanRefusalCause; message: string };

/** Where the scan was read, for the message, and how to get out of there. */
const DIALOG_REFUSALS: Record<RegisterDialog, string> = {
  help: "con la ayuda abierta. Cerrala",
  customItem: "con el ítem manual abierto. Cerralo",
  search: "con la búsqueda abierta. Cerrala",
  recentReceipts: "con Últimos tickets abierto. Cerralo",
};

/**
 * Only a scan read in the scan field adds to the ticket. One read under a
 * dialog is refused, even if the focus was still in the scan field (the
 * dialog was opening). One read in another text field is refused too: the
 * cashier was typing something else there. With no dialog open and the
 * focus outside any text field (on the page, or on a button after ± on a
 * row or picking the payment method), nothing hides the new line and
 * nothing typed is lost, so the code goes in and the focus goes back to
 * the scan field.
 */
export function routeScan(
  code: string,
  dialog: RegisterDialog | undefined,
  target: ScanTarget,
): ScanRoute {
  if (dialog !== undefined) {
    return {
      kind: "refused",
      cause: "dialog",
      message: `No se agregó ${code}: se escaneó ${DIALOG_REFUSALS[dialog]} y escanealo de nuevo.`,
    };
  }
  switch (target) {
    case "scanField": {
      return { kind: "entry" };
    }
    case "textField": {
      return {
        kind: "refused",
        cause: "field",
        message: `No se agregó ${code}: se escaneó con el cursor en otro campo y no en el de código. Escanealo de nuevo.`,
      };
    }
    case "other": {
      return { kind: "code" };
    }
  }
}
