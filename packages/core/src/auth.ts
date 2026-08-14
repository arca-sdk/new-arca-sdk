import { ArcaAuthError } from "./errors";

export interface ArcaAuthTicket {
  token: string;
  sign: string;
  expirationTime?: Date;
}

export type ArcaAuthProvider = () => Promise<ArcaAuthTicket>;

export type ArcaAuthInput = ArcaAuthTicket | ArcaAuthProvider;

export function isArcaAuthProvider(auth: ArcaAuthInput): auth is ArcaAuthProvider {
  return typeof auth === "function";
}

/** Resolves an auth input (static ticket or provider) and validates the result. */
export async function resolveAuthTicket(auth: ArcaAuthInput): Promise<ArcaAuthTicket> {
  const ticket = isArcaAuthProvider(auth) ? await auth() : auth;

  if (!ticket || typeof ticket.token !== "string" || ticket.token.length === 0) {
    throw new ArcaAuthError("ARCA auth provider must return a non-empty token.");
  }

  if (typeof ticket.sign !== "string" || ticket.sign.length === 0) {
    throw new ArcaAuthError("ARCA auth provider must return a non-empty sign.");
  }

  return ticket;
}
