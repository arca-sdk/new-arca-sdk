import {
  RECEPTOR_CONDITIONS_A,
  type InvoiceClass,
} from "@arca-sdk/core/invoice";

/** The class and receiver the next factura goes out with, as the operator set them. */
export interface Receiver {
  invoiceClass: InvoiceClass;
  /** Factura A: the receptor CUIT as typed. */
  receptorCuit: string;
  /** Factura A: the receptor IVA condition id, stringified. */
  receptorCondicionIVAId: string;
  /** Factura B: the optional DNI/CUIT as typed. */
  receptorDoc: string;
}

/**
 * The form as it starts: the issuer's default class (`classes[0]`, B for a
 * Responsable Inscripto, C for a Monotributista) and no receiver.
 */
export function defaultReceiver(classes: readonly InvoiceClass[]): Receiver {
  return {
    invoiceClass: classes[0]!,
    receptorCuit: "",
    receptorCondicionIVAId: String(RECEPTOR_CONDITIONS_A[0].id),
    receptorDoc: "",
  };
}

/**
 * The receiver once a factura went out with `sent`: back to the default.
 * The receiver was that customer's, and Factura A is the exception, so a
 * form left on it issues every following sale as an A for the same CUIT.
 *
 * Unless the form no longer holds `sent`: ARCA can take a while to answer,
 * and an operator who already set the next customer's class or receiver in
 * the meantime keeps it.
 */
export function receiverAfterInvoice(
  current: Receiver,
  sent: Receiver,
  classes: readonly InvoiceClass[],
): Receiver {
  const untouched =
    current.invoiceClass === sent.invoiceClass &&
    current.receptorCuit === sent.receptorCuit &&
    current.receptorCondicionIVAId === sent.receptorCondicionIVAId &&
    current.receptorDoc === sent.receptorDoc;
  return untouched ? defaultReceiver(classes) : current;
}
