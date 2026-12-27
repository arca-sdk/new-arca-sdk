import { describe, expect, it } from "vitest";
import { routeScan, type RegisterDialog } from "./scan-route.ts";

const DIALOGS: readonly RegisterDialog[] = [
  "help",
  "customItem",
  "search",
  "recentReceipts",
  "ticketPreview",
];

describe("routeScan", () => {
  it("reads a scan in the scan field as an entry", () => {
    expect(routeScan("1234", undefined, "scanField")).toEqual({
      kind: "entry",
    });
  });

  it("adds a scan read with the focus outside any text field", () => {
    expect(routeScan("1234", undefined, "other")).toEqual({ kind: "code" });
  });

  it("refuses a scan read in another text field", () => {
    expect(routeScan("1234", undefined, "textField")).toEqual({
      kind: "refused",
      cause: "field",
      message:
        "No se agregó 1234: se escaneó con el cursor en otro campo y no en el de código. Escanealo de nuevo.",
    });
  });

  it("refuses a scan read under any dialog, wherever the focus is", () => {
    for (const dialog of DIALOGS) {
      for (const target of ["scanField", "textField", "other"] as const) {
        expect(routeScan("1234", dialog, target)).toMatchObject({
          kind: "refused",
          cause: "dialog",
        });
      }
    }
  });

  it("says which dialog was open and to close it", () => {
    expect(routeScan("1234", "customItem", "textField")).toMatchObject({
      message:
        "No se agregó 1234: se escaneó con el ítem manual abierto. Cerralo y escanealo de nuevo.",
    });
    expect(routeScan("1234", "search", "textField")).toMatchObject({
      message:
        "No se agregó 1234: se escaneó con la búsqueda abierta. Cerrala y escanealo de nuevo.",
    });
    expect(routeScan("1234", "help", "other")).toMatchObject({
      message:
        "No se agregó 1234: se escaneó con la ayuda abierta. Cerrala y escanealo de nuevo.",
    });
    expect(routeScan("1234", "recentReceipts", "other")).toMatchObject({
      message:
        "No se agregó 1234: se escaneó con Últimos tickets abierto. Cerralo y escanealo de nuevo.",
    });
  });
});
