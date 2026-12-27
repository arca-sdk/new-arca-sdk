import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Block } from "@tanstack/react-router";
import { CircleCheck, LoaderCircle } from "lucide-react";
import { getPortalBridge, type HostedCommand, type HostedConnector } from "@arca-sdk/portal/bridge";
import { formatCuit } from "@arca-sdk/core/format";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { FieldDescription, FieldError, FieldGroup } from "@arca-sdk/ui/components/field";
import { certificateError, Credentials, environments, isEncrypted } from "./credentials";
import { activeDraft, type Enrollment } from "./enrollment";
import { BillingReview } from "./review";
import { reviewFields, selectPoint, type Review, type Settings, type SettingsInput } from "./model";
import type { LookupInput, LookupResult } from "./server";
import { SetupStatus } from "./status";

const subscribeNever = () => () => {};

interface Props {
  initial: Settings;
  ticketHeader?: boolean;
  hosted?: HostedConnector;
  lookup: (input: { data: LookupInput }) => Promise<LookupResult>;
  save: (input: { data: SettingsInput }) => Promise<unknown>;
}

export function ArcaSettingsForm({ initial, ticketHeader = false, lookup, save, hosted }: Props) {
  const queryClient = useQueryClient();
  const bridge = useSyncExternalStore(subscribeNever, getPortalBridge, () => undefined);
  const [review, setReview] = useState(initial.configured);
  const [draft, setDraft] = useState<LookupInput>({
    cuit: initial.configured ? String(initial.cuit) : "",
    environment: initial.configured ? initial.environment : "homologacion",
  });
  const [enrollment, setEnrollment] = useState<Enrollment>();
  const [result, setResult] = useState<LookupResult>();
  const [edits, setEdits] = useState<Partial<Review>>({});
  const [pending, setPending] = useState<"credentials" | "portal" | "lookup" | "save">();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const busy = pending !== undefined;
  const cuit = draft.cuit.replace(/\D/g, "");
  const fields = { ...reviewFields(initial, draft, result), ...edits };
  const input = activeDraft(draft, enrollment);
  const portal = typeof enrollment === "object" ? enrollment.portal : undefined;
  const connected = !!portal && !portal.warning && !!input.certificatePem;
  const consulting = pending === "lookup" || !!result?.pendingPadron;
  const useSaved = !enrollment && initial.configured;
  const canContinue =
    cuit.length === 11 &&
    !certificateError(input.certificatePem) &&
    (!isEncrypted(input.privateKeyPem) || Boolean(input.privateKeyPassphrase)) &&
    (input.certificatePem?.trim() || (useSaved && initial.hasCertificate)) &&
    (input.privateKeyPem?.trim() || (useSaved && initial.hasPrivateKey));
  const validPoint =
    /^\d{1,5}$/.test(fields.pointOfSale) &&
    Number(fields.pointOfSale) > 0 &&
    (!result?.points || result.points.includes(Number(fields.pointOfSale)));
  const canSave = canContinue && fields.issuerIvaCondition && validPoint;

  const connecting = pending === "portal";
  const connection = useRef<AbortController | null>(null);
  useEffect(() => () => connection.current?.abort(), []);
  // Guided and local requests have no recovery copy if this route unmounts.
  const hasUnsavedKey =
    (typeof enrollment === "object" && !portal?.hosted) || (connecting && !!bridge);

  function clearStatus() {
    setError("");
    setSaved(false);
  }

  function updateDraft(changes: Partial<LookupInput>) {
    clearStatus();
    setDraft({ ...draft, ...changes });
    setResult(undefined);
    if (changes.cuit !== undefined && changes.cuit.replace(/\D/g, "") !== cuit) {
      setEdits({});
    } else if (changes.environment && changes.environment !== draft.environment) {
      const next = { ...edits };
      delete next.pointOfSale;
      setEdits(next);
    }
  }

  // Keep PEMs in this form alone. No query keys, mutation variables or
  // cached responses include the credentials.
  function credentials(): LookupInput {
    return {
      ...input,
      cuit,
      certificatePem: input.certificatePem?.trim() || undefined,
      privateKeyPem: input.privateKeyPem?.trim() || undefined,
    };
  }

  function showReview(next: LookupResult) {
    setResult(next);
    setReview(true);
    if (!next.pendingPadron) return;
    // While the registry is pending the operator can edit or save the form.
    // Never apply a late response to different credentials or a newer lookup.
    void next.pendingPadron
      .catch(() => ({
        padronError:
          "Se interrumpió la consulta. Podés completar los datos a mano o volver a consultar.",
        persona: undefined,
      }))
      .then(({ persona, padronError }) => {
        setResult((current) =>
          current === next
            ? {
                ...current,
                pendingPadron: undefined,
                persona: persona ?? current.persona,
                padronError,
              }
            : current,
        );
      });
  }

  async function connect(command?: HostedCommand) {
    if (busy || connection.current || (command ? !hosted || bridge : !bridge)) return;
    clearStatus();
    const controller = new AbortController();
    connection.current = controller;
    if (!command)
      controller.signal.addEventListener(
        "abort",
        () => {
          void bridge?.("cancel").catch(() => {});
        },
        { once: true },
      );
    setPending("portal");
    try {
      const outcome = command
        ? await hosted!(command, controller.signal)
        : await bridge!({
            environment: draft.environment,
            cuit: draft.cuit.trim() ? cuit : undefined,
          });
      connection.current = null;
      if (command?.action === "discard" && outcome.status === "cancelled") {
        setEnrollment(undefined);
        setResult(undefined);
        return;
      }
      if (outcome.status === "cancelled") return;
      if (outcome.status === "error") {
        setError(outcome.message);
        return;
      }
      const nextDraft = { cuit: outcome.cuit, environment: draft.environment };
      const nextEnrollment = {
        ...outcome.request,
        portal: {
          alias: outcome.alias,
          padron: outcome.padron,
          warning: outcome.message,
          hosted: !!command,
        },
      };
      setDraft(nextDraft);
      setEnrollment(nextEnrollment);
      setResult(undefined);
      setEdits({});
      if (
        !controller.signal.aborted &&
        outcome.status === "connected" &&
        outcome.request.certificatePem
      ) {
        setPending("lookup");
        const next = await lookup({
          data: {
            ...activeDraft(nextDraft, nextEnrollment),
            skipPadron: !outcome.padron,
            deferPadron: true,
          },
        }).catch(() => undefined);
        if (!next) {
          setError(
            "El certificado ya está listo. Volvé a consultar los datos o completalos a mano.",
          );
          return;
        }
        showReview(next);
      }
    } catch {
      setError(
        command
          ? "No se pudo completar la conexión. Elegí «Recuperar conexión» antes de solicitar otro certificado."
          : "No se pudo completar la conexión. Revisá el estado en ARCA antes de volver a intentarlo.",
      );
    } finally {
      connection.current = null;
      setPending(undefined);
    }
  }

  async function autofill() {
    if (busy || consulting || !canContinue) return;
    clearStatus();
    setPending("lookup");
    try {
      const data = { ...credentials(), deferPadron: true, skipPadron: portal?.padron === false };
      const next = await lookup({ data });
      // Keep the previous taxpayer details on a failed retry. A failed WSFE
      // call leaves the selected number editable, without a stale option list.
      showReview({ ...next, persona: next.persona ?? result?.persona });
      // Preserve manual corrections and a valid selection when retrying a
      // failed service. Never carry an unavailable point into the new list.
      setEdits({
        ...edits,
        pointOfSale: selectPoint(next.points, fields.pointOfSale),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo consultar ARCA.");
    } finally {
      setPending(undefined);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!review || !canSave || !fields.issuerIvaCondition || busy) return;
    clearStatus();
    setPending("save");
    try {
      await save({
        data: {
          ...credentials(),
          ...(typeof enrollment === "object" && enrollment.portal?.hosted
            ? { enrollmentAlias: enrollment.portal.alias }
            : {}),
          cuit: Number(cuit),
          pointOfSale: Number(fields.pointOfSale),
          issuerIvaCondition: fields.issuerIvaCondition,
          facturaALeyenda:
            fields.issuerIvaCondition === "responsable_inscripto" && fields.facturaALeyenda
              ? true
              : undefined,
          ...(ticketHeader
            ? {
                businessName: fields.businessName.trim() || undefined,
                businessAddress: fields.businessAddress.trim() || undefined,
                grossIncome: fields.grossIncome.trim() || undefined,
                activityStart: fields.activityStart.trim() || undefined,
              }
            : {}),
        },
      });
      setEnrollment(undefined);
      setDraft({ cuit, environment: draft.environment });
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      setEdits({});
      setResult(undefined);
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo guardar la configuración.");
    } finally {
      setPending(undefined);
    }
  }

  return (
    <Card>
      {hasUnsavedKey ? (
        <Block
          enableBeforeUnload
          shouldBlockFn={({ current, next }) =>
            current.routeId !== next.routeId &&
            !window.confirm(
              "Si salís de Configuración sin guardar, podés perder la clave privada. ¿Querés salir?",
            )
          }
        />
      ) : null}
      <CardHeader>
        <CardTitle>Configuración de ARCA</CardTitle>
        <CardDescription>
          {review
            ? `CUIT ${formatCuit(Number(cuit))} · ${environments.find((item) => item.value === draft.environment)?.label}`
            : bridge || hosted
              ? "Elegí el entorno para conectar tu negocio. Usá Producción para emitir facturas reales."
              : "Elegí el entorno y solicitá un certificado o usá los archivos que ya tenés."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit}>
          {connecting ? (
            <div className="mb-4 grid justify-items-start gap-2">
              <SetupStatus title="Conectando con ARCA…">
                {bridge
                  ? "Seguí en la ventana de ARCA y confirmá los permisos en el asistente local."
                  : "Mantené esta pestaña abierta. Cancelar no revierte los cambios que ARCA ya confirmó."}
              </SetupStatus>
              <Button type="button" variant="outline" onClick={() => connection.current?.abort()}>
                Cancelar conexión
              </Button>
            </div>
          ) : null}
          <fieldset disabled={busy} className="min-w-0">
            <FieldGroup>
              {!initial.configured ? (
                <ol className="grid grid-cols-2 text-sm font-medium">
                  <li
                    aria-current={!review ? "step" : undefined}
                    className="border-b-2 pb-2 text-muted-foreground aria-[current=step]:border-primary aria-[current=step]:text-foreground"
                  >
                    1. Credenciales
                  </li>
                  <li
                    aria-current={review ? "step" : undefined}
                    className="border-b-2 pb-2 text-muted-foreground aria-[current=step]:border-primary aria-[current=step]:text-foreground"
                  >
                    2. Revisar datos
                  </li>
                </ol>
              ) : null}
              {connected && (review || pending === "lookup") ? (
                <div className="flex items-center gap-2 text-sm font-medium">
                  <CircleCheck aria-hidden="true" className="size-4 shrink-0" />
                  Certificado y clave privada cargados
                </div>
              ) : null}
              {pending === "lookup" ? (
                <SetupStatus title="Consultando ARCA…">
                  {portal?.padron === false
                    ? "Estamos buscando tus puntos de venta."
                    : "Estamos buscando tus puntos de venta y consultando tus datos fiscales en el padrón."}
                </SetupStatus>
              ) : null}
              {review ? (
                <>
                  <BillingReview
                    environment={draft.environment}
                    fields={fields}
                    result={result}
                    ticketHeader={ticketHeader}
                    busy={busy}
                    refreshing={pending === "lookup"}
                    update={(changes) => {
                      clearStatus();
                      setEdits({ ...edits, ...changes });
                    }}
                  />
                  {canContinue && !canSave && result?.points?.length !== 0 ? (
                    <FieldDescription>
                      {!fields.issuerIvaCondition && !validPoint
                        ? "Para guardar, elegí tu condición frente al IVA e indicá un punto de venta."
                        : !fields.issuerIvaCondition
                          ? "Para guardar, elegí tu condición frente al IVA."
                          : "Para guardar, indicá un punto de venta válido."}
                    </FieldDescription>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        clearStatus();
                        setReview(false);
                      }}
                    >
                      {initial.configured ? "Editar credenciales" : "Volver"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy || consulting || !canContinue}
                      onClick={autofill}
                    >
                      {consulting ? (
                        <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
                      ) : null}
                      {consulting ? "Consultando…" : "Actualizar desde ARCA"}
                    </Button>
                    <Button type="submit" disabled={!canSave || busy}>
                      {pending === "save" ? "Guardando…" : "Guardar configuración"}
                    </Button>
                  </div>
                </>
              ) : connected && pending === "lookup" ? null : (
                <>
                  <Credentials
                    initial={initial}
                    onConnect={bridge ? () => connect() : undefined}
                    onHosted={!bridge && hosted ? connect : undefined}
                    draft={draft}
                    enrollment={enrollment}
                    onEnrollment={(value) => {
                      if (!value && typeof enrollment === "object" && enrollment.portal?.hosted) {
                        void connect({
                          action: "discard",
                          environment: draft.environment,
                          alias: enrollment.portal.alias,
                        });
                        return;
                      }
                      clearStatus();
                      setResult(undefined);
                      setEnrollment(value);
                    }}
                    update={updateDraft}
                    busy={busy}
                    onBusy={(working) => setPending(working ? "credentials" : undefined)}
                  />
                  {enrollment !== "prepare" && ((!bridge && !hosted) || canContinue) ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        disabled={busy || consulting || !canContinue}
                        onClick={autofill}
                      >
                        {consulting ? (
                          <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
                        ) : null}
                        {consulting ? "Consultando…" : "Autocompletar desde ARCA"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy || !canContinue}
                        onClick={() => {
                          clearStatus();
                          setResult(undefined);
                          setReview(true);
                        }}
                      >
                        {initial.configured ? "Continuar sin consultar" : "Completar a mano"}
                      </Button>
                    </div>
                  ) : null}
                  <FieldDescription>
                    Al consultar o guardar, el certificado y la clave privada se envían al servidor
                    de la aplicación. La configuración se guarda cifrada al confirmar.
                    {!hosted || bridge ? " Ingresá tu clave fiscal únicamente en ARCA." : null}
                  </FieldDescription>
                </>
              )}
              {error ? <FieldError>{error}</FieldError> : null}
              {saved ? (
                <p role="status" className="text-sm">
                  Configuración guardada.
                </p>
              ) : null}
            </FieldGroup>
          </fieldset>
        </form>
      </CardContent>
    </Card>
  );
}
