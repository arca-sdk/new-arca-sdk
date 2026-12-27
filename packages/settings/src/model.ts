import type { ArcaEnvironment } from "@arca-sdk/core";
import type { LookupInput, LookupResult } from "./server";

export type IvaCondition = "monotributo" | "responsable_inscripto";

interface TicketHeader {
  businessName?: string;
  businessAddress?: string;
  grossIncome?: string;
  activityStart?: string;
}

interface Billing extends TicketHeader {
  pointOfSale: number;
  issuerIvaCondition: IvaCondition;
  facturaALeyenda?: boolean;
}

export type SettingsInput = Omit<LookupInput, "cuit"> &
  Billing & { cuit: number; enrollmentAlias?: string };
export type Settings =
  | { configured: false }
  | (Billing & {
      configured: true;
      cuit: number;
      environment: ArcaEnvironment;
      hasCertificate: boolean;
      hasPrivateKey: boolean;
    });

export interface Review {
  pointOfSale: string;
  issuerIvaCondition: IvaCondition | "";
  facturaALeyenda: boolean;
  businessName: string;
  businessAddress: string;
  grossIncome: string;
  activityStart: string;
}

/** Never assume the business uses point 1. Keep a valid selection on refresh. */
export function selectPoint(points: number[] | undefined, current: string): string {
  if (!points) return current;
  if (points.length === 1) return String(points[0]);
  return points.includes(Number(current)) ? String(Number(current)) : "";
}

export function reviewFields(initial: Settings, draft: LookupInput, lookup?: LookupResult): Review {
  const sameIssuer = initial.configured && initial.cuit === Number(draft.cuit.replace(/\D/g, ""));
  const saved = sameIssuer ? initial : undefined;
  const point = saved && saved.environment === draft.environment ? String(saved.pointOfSale) : "";
  const persona = lookup?.persona;
  return {
    pointOfSale: selectPoint(lookup?.points, point),
    issuerIvaCondition: persona?.ivaCondition ?? saved?.issuerIvaCondition ?? "",
    facturaALeyenda: saved?.facturaALeyenda ?? false,
    businessName: persona?.razonSocial ?? saved?.businessName ?? "",
    businessAddress: persona?.address ?? saved?.businessAddress ?? "",
    grossIncome: saved?.grossIncome ?? "",
    activityStart: saved?.activityStart ?? "",
  };
}
