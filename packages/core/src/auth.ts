import * as Effect from "effect/Effect";
import { ArcaAuthError } from "./errors";

export interface ArcaAuthTicket {
  token: string;
  sign: string;
  expirationTime?: Date;
}

export interface ArcaAuthProvider {
  (): Promise<ArcaAuthTicket>;
  /** Built-in providers can run in the calling fiber, sharing its clock and cancellation. */
  readonly ticketEffect?: Effect.Effect<ArcaAuthTicket, ArcaAuthError>;
}

export type ArcaAuthInput = ArcaAuthTicket | ArcaAuthProvider;

export function isArcaAuthProvider(auth: ArcaAuthInput): auth is ArcaAuthProvider {
  return typeof auth === "function";
}

/** Resolves an auth input (static ticket or provider) and validates the result. */
export function resolveAuthTicket(auth: ArcaAuthInput): Promise<ArcaAuthTicket> {
  return Effect.runPromise(resolveAuthTicketEffect(auth));
}

// Custom providers and stores may reject with application-specific errors.
// Keep their identity across the Promise boundary. Only SDK auth failures
// belong in the typed channel (e.g. so a cache outage isn't a WSAA refusal).
export function authFailure(cause: unknown) {
  return cause instanceof ArcaAuthError ? Effect.fail(cause) : Effect.die(cause);
}

export const resolveAuthTicketEffect = Effect.fn("Arca.resolveAuthTicket")(function* (auth: ArcaAuthInput) {
  const ticket = isArcaAuthProvider(auth)
    ? yield* (
        auth.ticketEffect ??
        Effect.tryPromise({
          try: () => auth(),
          catch: (cause) => cause,
        }).pipe(Effect.catch(authFailure))
      )
    : auth;

  if (!ticket || typeof ticket.token !== "string" || ticket.token.length === 0) {
    return yield* Effect.fail(new ArcaAuthError("ARCA auth provider must return a non-empty token."));
  }
  if (typeof ticket.sign !== "string" || ticket.sign.length === 0) {
    return yield* Effect.fail(new ArcaAuthError("ARCA auth provider must return a non-empty sign."));
  }
  return ticket;
});
