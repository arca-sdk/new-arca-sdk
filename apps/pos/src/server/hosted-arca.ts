import { createHmac, randomUUID } from "node:crypto";
import { clerkAuthorizedParties } from "@arca-sdk/config/clerk";
import { normalizeCuit } from "@arca-sdk/core";
import type { ConnectionResult, PendingEnrollment } from "@arca-sdk/portal";
import type { HostedCommand } from "@arca-sdk/portal/bridge";
import { auth } from "@clerk/tanstack-react-start/server";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import { env } from "#/env";
import { requireSession, type UserSession } from "./auth";
import { createConvexClient } from "./convex";
import { decrypt, encrypt } from "./crypto";

const environment = z.enum(["production", "homologacion"]);
const commands = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("connect"),
    environment,
    cuit: z.string().regex(/^\d{11}$/),
    password: z.string().min(1).max(256),
    padron: z.boolean(),
    consent: z.literal(true),
  }),
  z.strictObject({ action: z.literal("recover"), environment }),
  z.strictObject({
    action: z.literal("discard"),
    environment,
    alias: z.string().regex(/^arca[a-f0-9]{12}$/),
  }),
]);
const failure = (message: string) => ({ status: "error" as const, message });
const busy = failure(
  "Ya hay una conexión en curso. Esperá unos minutos y elegí «Recuperar conexión».",
);
const recover = failure(
  "Ya hay una solicitud para este entorno. Elegí «Recuperar conexión» antes de iniciar otra.",
);

// Each invocation owns a fresh browser. Only share extraction of the immutable
// executable, as Fluid Compute can start concurrent requests in the same process.
let executable: Promise<string> | undefined;
async function launch() {
  const [{ default: chromium }, { launchHeadless }] = await Promise.all([
    import("@sparticuz/chromium"),
    import("@arca-sdk/portal/hosted"),
  ]);
  executable ??= chromium.executablePath().catch((error: unknown) => {
    executable = undefined;
    throw error;
  });
  return launchHeadless(await executable);
}

export async function runEnrollment(
  session: UserSession,
  command: HostedCommand,
  signal: AbortSignal,
  checkpointClient: () => Promise<UserSession["convex"]> = async () => session.convex,
): Promise<ConnectionResult> {
  const { environment } = command;
  const { convex, userId, orgId } = session;
  // Never decrypt arbitrary Convex ciphertext as a recovery response. The
  // authenticated scope separates this from saved keys and other tenants.
  const scope = (lease: string, alias: string) =>
    JSON.stringify(["pos-enrollment-v1", orgId, userId, environment, lease, alias]);
  if (command.action === "discard") {
    await convex.mutation(api.config.discardEnrollment, { environment, alias: command.alias });
    return { status: "cancelled" };
  }
  if (command.action === "recover") {
    const pending = await convex.query(api.config.pendingEnrollment, { environment });
    if (!pending) return failure("No hay una conexión pendiente para tu usuario en este entorno.");
    if (pending.busy) return busy;
    const result = JSON.parse(
      decrypt(pending.draft, scope(pending.lease, pending.alias)),
    ) as PendingEnrollment;
    if (result.status === "incomplete" && !result.message) {
      result.message =
        "La conexión se interrumpió. Revisá el alias y sus permisos en ARCA antes de continuar.";
    }
    return result;
  }

  try {
    normalizeCuit(command.cuit);
  } catch {
    return failure("Revisá los 11 dígitos del CUIT.");
  }
  const lease = randomUUID();
  const subject = createHmac("sha256", Buffer.from(env.CONFIG_ENCRYPTION_KEY, "base64"))
    .update("pos-enrollment-limit-" + command.cuit)
    .digest("hex");
  const reservation = await convex.mutation(api.config.reserveEnrollment, {
    environment,
    lease,
    subject,
  });
  if (reservation === "limited")
    return failure("Alcanzaste el límite de intentos. Esperá 15 minutos.");
  if (reservation === "busy") return busy;
  if (reservation === "recover") return recover;

  const checkpoint = async (finish: boolean, draft?: PendingEnrollment) => {
    const client = await checkpointClient();
    await client.mutation(api.config.checkpointEnrollment, {
      environment,
      lease,
      finish,
      checkpoint: draft
        ? {
            alias: draft.alias,
            draft: encrypt(JSON.stringify(draft), scope(lease, draft.alias)),
          }
        : undefined,
    });
  };
  let result: ConnectionResult | undefined;
  try {
    const { connectHosted } = await import("@arca-sdk/portal/hosted");
    const deadline = AbortSignal.timeout(180_000);
    result = await connectHosted(command, {
      launch,
      signal: AbortSignal.any([signal, deadline]),
      checkpoint: (draft) => checkpoint(false, draft),
    });
    if (result.status === "cancelled" && deadline.aborted) {
      return failure(
        "Se agotó el tiempo de espera. Elegí «Recuperar conexión» antes de volver a intentarlo.",
      );
    }
    return result;
  } finally {
    // A lost final update must not hide the key already returned by ARCA.
    // The prior checkpoint survives and the reservation expires independently.
    await checkpoint(true, result && "request" in result ? result : undefined).catch(() => {});
  }
}

export async function hostedArcaResponse(request: Request) {
  const reply = (result: ConnectionResult, status = 200) =>
    Response.json(result, {
      status,
      headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  const forbidden = () => reply(failure("Iniciá sesión como administrador del negocio."), 403);
  try {
    const origin = new URL(request.url).origin;
    if (
      request.method !== "POST" ||
      request.headers.get("origin") !== origin ||
      !clerkAuthorizedParties({ port: 4001, defaultOrigin: "https://pos.sur.uno" }).includes(
        origin,
      ) ||
      request.headers.get("content-type")?.split(";")[0] !== "application/json"
    )
      return forbidden();
    const identity = await auth();
    if (!identity.userId || !identity.orgId || identity.orgRole !== "org:admin") return forbidden();
    const session = await requireSession();
    if (session.orgId !== identity.orgId || session.userId !== identity.userId) return forbidden();

    const invalid = () => reply(failure("Revisá el CUIT, la clave fiscal y los permisos."), 400);
    if (Number(request.headers.get("content-length")) > 4096) return invalid();
    const parsed = commands.safeParse(await readCommand(request));
    if (!parsed.success) return invalid();
    // A browser run can outlast the incoming Clerk JWT. Keep the reservation
    // bound to the original identity. Convex checks the lease and admin again
    // on every checkpoint, including those made with a refreshed session.
    let client = session.convex;
    let expiresAt = identity.sessionClaims.exp * 1_000;
    const checkpointClient = async () => {
      const now = Date.now();
      if (expiresAt <= now + 10_000) {
        const token = await identity.getToken({ expiresInSeconds: 60 });
        if (!token) throw new Error("La sesión venció.");
        client = createConvexClient(token);
        expiresAt = now + 60_000;
      }
      return client;
    };
    return reply(await runEnrollment(session, parsed.data, request.signal, checkpointClient));
  } catch {
    // No raw validation, browser, database or request errors in telemetry.
    return reply(
      failure(
        "No se pudo completar la conexión. Probá «Recuperar conexión» antes de volver a solicitarla.",
      ),
      503,
    );
  }
}

async function readCommand(request: Request): Promise<unknown> {
  const body = await request.text();
  if (body.length > 4096) return;
  try {
    return JSON.parse(body);
  } catch {
    return;
  }
}
