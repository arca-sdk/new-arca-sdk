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
  certificatePem: z.string().trim().min(1).optional(),
  privateKeyPem: z.string().trim().min(1).optional(),
  privateKeyPassphrase: z.string().optional(),
});

export type LookupInput = z.infer<typeof lookupSchema>;

export interface LookupResult {
  persona?: PadronPersonaResult;
  padronError?: string;
  /** An empty list means ARCA confirmed there are no eligible points. */
  points?: number[];
  pointsError?: string;
}

export function activePoints(rows: PtoVenta[]): number[] {
  const numbers = new Set<number>();
  for (const row of rows) {
    // WSFE can also send the literal "NULL" for an absent deactivation date.
    const deactivated = row.FchBaja?.trim().toUpperCase();
    if (
      row.EmisionTipo?.trim().toUpperCase() === "CAE" &&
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
  console.error(`[ARCA ${service}]`, error);
  if (Cause.isTimeoutError(error)) {
    return service === "padron"
      ? "El padrón no respondió a tiempo. Volvé a intentar o completá los datos a mano."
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
  const { registry, sales } = await Effect.runPromise(
    Effect.all(
      {
        registry: padron
          .getPersonaEffect(credentials.cuit)
          .pipe(Effect.timeout("15 seconds"), Effect.exit),
        sales: wsfe.execute("FEParamGetPtosVenta").pipe(Effect.timeout("15 seconds"), Effect.exit),
      },
      { concurrency: 2 },
    ),
  );

  const result: LookupResult = {};
  if (Exit.isFailure(registry)) {
    result.padronError = serviceError("padron", registry.cause);
  } else if (!registry.value.found) {
    result.padronError = registry.value.error || "No se encontró constancia para ese CUIT.";
  } else {
    result.persona = registry.value;
  }
  if (Exit.isFailure(sales)) {
    result.pointsError = serviceError("wsfe", sales.cause);
  } else if (sales.value.Errors?.Err?.length) {
    console.error("[ARCA FEParamGetPtosVenta]", sales.value.Errors.Err);
    result.pointsError =
      "ARCA rechazó la consulta de puntos de venta. Revisá el CUIT y el entorno.";
  } else {
    result.points = activePoints(sales.value.ResultGet?.PtoVenta ?? []);
  }
  return result;
}
