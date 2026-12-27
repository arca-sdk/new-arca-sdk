import type { ArcaEnvironment } from "@arca-sdk/core";
import type { CertificateRequest } from "@arca-sdk/core/certificate";

/** No arbitrary URLs, portal commands or login credentials cross this boundary. */
export interface ConnectionRequest {
  environment: ArcaEnvironment;
  /** If supplied, the selected certificate holder must match. */
  cuit?: string;
}

export type ConnectionResult =
  | { status: "cancelled" }
  | { status: "error"; message: string }
  | {
      status: "connected" | "incomplete";
      cuit: string;
      alias: string;
      padron: boolean;
      request: CertificateRequest & { certificatePem?: string };
      message?: string;
    };

export type PortalBridge = (request: ConnectionRequest | "cancel") => Promise<ConnectionResult>;

/** Exclusive to the first-party hosted POS. Never expose these commands on the local bridge. */
export type HostedCommand = { environment: ArcaEnvironment } & (
  | { action: "connect"; cuit: string; password: string; padron: boolean; consent: true }
  | { action: "recover" }
  | { action: "discard"; alias: string }
);
export type HostedConnector = (
  command: HostedCommand,
  signal?: AbortSignal,
) => Promise<ConnectionResult>;

export function getPortalBridge(): PortalBridge | undefined {
  return (globalThis as typeof globalThis & { arcaConnect?: PortalBridge }).arcaConnect;
}

export function isSettingsPage(origin: string, url: string): boolean {
  if (!URL.canParse(url)) return false;
  const target = new URL(url);
  return (
    target.origin === origin &&
    /^\/settings\/?$/.test(target.pathname) &&
    (target.protocol === "https:" ||
      (target.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)))
  );
}
