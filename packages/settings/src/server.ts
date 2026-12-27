import { createPrivateKey, X509Certificate } from "node:crypto";
import {
  ArcaAuthError,
  normalizeCuit,
  unreachableArcaError,
  type ArcaCredentials,
  type PadronClient,
  type PadronPersonaResult,
  type PtoVenta,
  type WsfeClient,
} from "@arca-sdk/core";
import { describeErrorForUser, describePadronErrorForUser } from "@arca-sdk/core/invoice";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { z } from "zod";

export const lookupSchema = z.object({
  cuit: z.string().trim().min(1, "Ingresá un CUIT"),
  environment: z.enum(["production", "homologacion"]),
  skipPadron: z.boolean().optional(),
  deferPadron: z.boolean().optional(),
  certificatePem: z.string().trim().min(1).optional(),
  privateKeyPem: z.string().trim().min(1).optional(),
  privateKeyPassphrase: z.string().optional(),
});

export type LookupInput = z.infer<typeof lookupSchema>;

export interface RegistryResult {
  persona?: PadronPersonaResult;
  padronError?: string;
}

export interface LookupResult extends RegistryResult {
  /** TanStack Start can send the WSFE result while this lookup is still running. */
  pendingPadron?: Promise<RegistryResult>;
  /** When present, only these CAE points may be selected. */
  points?: number[];
  /** Homologación accepted test vouchers even when WSFE returned no rows. */
  manualTestPoint?: true;
  pointsError?: string;
}

export function activePoints(rows: PtoVenta[]): number[] {
  const numbers = new Set<number>();
  for (const row of rows) {
    // Production includes the tax regime in labels such as "CAE - Monotributo".
    // Match the exact mode so CAEA points remain excluded.
    const mode = row.EmisionTipo?.split("-", 1)[0]?.trim().toUpperCase();
    // WSFE can also send the literal "NULL" for an absent deactivation date.
    const deactivated = row.FchBaja?.trim().toUpperCase();
    if (
      mode === "CAE" &&
      row.Bloqueado?.trim().toUpperCase() === "N" &&
      (!deactivated || deactivated === "NULL") &&
      Number.isInteger(row.Nro) &&
      row.Nro > 0 &&
      row.Nro <= 99_999
    ) {
      numbers.add(row.Nro);
    }
  }
  return [...numbers].sort((a, b) => a - b);
}

type CredentialInput = Omit<LookupInput, "cuit"> & { cuit: string | number };

async function resolveCredentials(
  draft: CredentialInput,
  loadSaved: () => Promise<ArcaCredentials>,
): Promise<ArcaCredentials> {
  let cuit: number;
  try {
    cuit = normalizeCuit(draft.cuit);
  } catch {
    throw new Error("El CUIT ingresado no es válido (revisá el dígito verificador).");
  }
  const saved = draft.certificatePem && draft.privateKeyPem ? undefined : await loadSaved();
  const certificatePem = draft.certificatePem ?? saved?.certificatePem;
  const privateKeyPem = draft.privateKeyPem ?? saved?.privateKeyPem;
  const privateKeyPassphrase =
    draft.privateKeyPassphrase || (draft.privateKeyPem ? undefined : saved?.privateKeyPassphrase);
  if (!certificatePem || !privateKeyPem) {
    throw new Error("Cargá el certificado y la clave privada.");
  }

  return {
    cuit,
    environment: draft.environment,
    certificatePem,
    privateKeyPem,
    privateKeyPassphrase,
  };
}

function validateKeyPair({ certificatePem, privateKeyPem, privateKeyPassphrase }: ArcaCredentials) {
  let matches: boolean;
  try {
    const key = createPrivateKey({ key: privateKeyPem, passphrase: privateKeyPassphrase });
    matches = new X509Certificate(certificatePem).checkPrivateKey(key);
  } catch {
    throw new Error("Revisá el certificado, la clave privada en formato PEM y su contraseña.");
  }
  if (!matches) throw new Error("La clave privada no corresponde al certificado.");
}

/** Manual setup skips ARCA. Validate the complete pair locally before any write. */
export async function validateCredentialsForSave(
  draft: CredentialInput,
  loadSaved: () => Promise<ArcaCredentials>,
): Promise<void> {
  validateKeyPair(await resolveCredentials(draft, loadSaved));
}

function serviceError(service: "padron" | "wsfe", cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  // SDK errors can carry a snippet of ARCA's response, including issuer data.
  console.error(`[ARCA ${service}]`, error instanceof Error ? error.name : "Lookup failed");
  if (Cause.isTimeoutError(error)) {
    return service === "padron"
      ? "El padrón no respondió a tiempo. Podés completar los datos a mano o volver a consultar."
      : "ARCA no respondió a tiempo. Volvé a intentar o ingresá el punto de venta a mano.";
  }
  if (unreachableArcaError(error)) return describeErrorForUser(error);
  if (error instanceof ArcaAuthError) {
    return service === "padron"
      ? describePadronErrorForUser(error)
      : "No se pudo iniciar sesión en facturación electrónica. Revisá el entorno y la autorización del certificado para WSFE.";
  }
  return service === "padron"
    ? "No se pudo consultar el padrón. Podés completar los datos a mano."
    : "No se pudieron consultar los puntos de venta. Podés ingresar el número a mano.";
}

async function queryRegistry(
  padron: PadronClient,
  cuit: ArcaCredentials["cuit"],
): Promise<RegistryResult> {
  const registry = await Effect.runPromise(
    padron.getPersonaEffect(cuit).pipe(Effect.timeout("15 seconds"), Effect.exit),
  );
  if (Exit.isFailure(registry)) return { padronError: serviceError("padron", registry.cause) };
  if (!registry.value.found) {
    return { padronError: registry.value.error || "No se encontró constancia para ese CUIT." };
  }
  return { persona: registry.value };
}

/** Both services authenticate separately. A refusal or timeout on one must
 * leave the other service's result available for review. */
export async function lookupIssuer(
  draft: LookupInput,
  loadSaved: () => Promise<ArcaCredentials>,
  clientsFor: (credentials: ArcaCredentials) => { padron: PadronClient; wsfe: WsfeClient },
): Promise<LookupResult> {
  const credentials = await resolveCredentials(draft, loadSaved);
  // A cached WSAA ticket is keyed by certificate alone. Verify a replacement
  // key before consulting the cache, even if the ticket is still valid.
  if (draft.certificatePem || draft.privateKeyPem || draft.privateKeyPassphrase) {
    validateKeyPair(credentials);
  }
  const { padron, wsfe } = clientsFor(credentials);
  const registry = draft.skipPadron ? undefined : queryRegistry(padron, credentials.cuit);
  const sales = await Effect.runPromise(
    wsfe.execute("FEParamGetPtosVenta").pipe(Effect.timeout("15 seconds"), Effect.exit),
  );

  const result: LookupResult = {};
  if (Exit.isFailure(sales)) {
    result.pointsError = serviceError("wsfe", sales.cause);
  } else if (sales.value.Errors?.Err?.some((err) => err.Code !== 602)) {
    console.error(
      "[ARCA FEParamGetPtosVenta]",
      sales.value.Errors.Err.map((err) => err.Code),
    );
    result.pointsError =
      "ARCA rechazó la consulta de puntos de venta. Revisá el CUIT y el entorno.";
  } else {
    // In homologación, 602 ("Sin Resultados") can coexist with a working
    // test series. Only allow manual entry for an absent catalog, never
    // when ARCA listed points but they were all blocked or ineligible.
    const rows = sales.value.ResultGet?.PtoVenta ?? [];
    if (credentials.environment === "homologacion" && rows.length === 0) {
      result.manualTestPoint = true;
    } else {
      result.points = activePoints(rows);
    }
  }
  if (!registry) return result;
  if (draft.deferPadron) return { ...result, pendingPadron: registry };
  return { ...result, ...(await registry) };
}
