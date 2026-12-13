import { describe, expect, it } from "vitest";
import { defaultReceiver, receiverAfterInvoice, type Receiver } from "./receiver.ts";

const RI_CLASSES = ["B", "A"] as const;

const facturaA: Receiver = {
  invoiceClass: "A",
  receptorCuit: "20-12345678-6",
  receptorCondicionIVAId: "6",
  receptorDoc: "",
};

describe("defaultReceiver", () => {
  it("starts on the issuer's first class with no receiver", () => {
    expect(defaultReceiver(RI_CLASSES)).toEqual({
      invoiceClass: "B",
      receptorCuit: "",
      receptorCondicionIVAId: "1",
      receptorDoc: "",
    });
    expect(defaultReceiver(["C"]).invoiceClass).toBe("C");
  });
});

describe("receiverAfterInvoice", () => {
  it("goes back to Factura B with no CUIT after a Factura A", () => {
    expect(receiverAfterInvoice({ ...facturaA }, facturaA, RI_CLASSES)).toEqual(
      defaultReceiver(RI_CLASSES),
    );
  });

  it("goes back to the ALEY issuer's default too", () => {
    const aley: Receiver = { ...facturaA, invoiceClass: "ALEY" };
    expect(
      receiverAfterInvoice({ ...aley }, aley, ["B", "ALEY"]).invoiceClass,
    ).toBe("B");
  });

  it("clears a Factura B's DNI", () => {
    const facturaB: Receiver = {
      ...defaultReceiver(RI_CLASSES),
      receptorDoc: "30123456",
    };
    expect(receiverAfterInvoice({ ...facturaB }, facturaB, RI_CLASSES)).toEqual(
      defaultReceiver(RI_CLASSES),
    );
  });

  it("keeps the next customer's receiver typed while ARCA answered", () => {
    const next: Receiver = { ...facturaA, receptorCuit: "30-71234567-1" };
    expect(receiverAfterInvoice(next, facturaA, RI_CLASSES)).toBe(next);
  });

  it("keeps a class switched while ARCA answered", () => {
    const next: Receiver = { ...facturaA, invoiceClass: "B" };
    expect(receiverAfterInvoice(next, facturaA, RI_CLASSES)).toBe(next);
  });
});
