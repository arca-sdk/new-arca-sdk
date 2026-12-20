import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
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
import { Credentials, environments, isEncrypted } from "./credentials";
import { BillingReview } from "./review";
import { reviewFields, selectPoint, type Review, type Settings, type SettingsInput } from "./model";
import type { LookupInput, LookupResult } from "./server";

interface Props {
  initial: Settings;
  ticketHeader?: boolean;
  lookup: (input: { data: LookupInput }) => Promise<LookupResult>;
  save: (input: { data: SettingsInput }) => Promise<unknown>;
}

export function ArcaSettingsForm({ initial, ticketHeader = false, lookup, save }: Props) {
  const queryClient = useQueryClient();
  const [review, setReview] = useState(initial.configured);
  const [draft, setDraft] = useState<LookupInput>({
    cuit: initial.configured ? String(initial.cuit) : "",
    environment: initial.configured ? initial.environment : "homologacion",
  });
  const [result, setResult] = useState<LookupResult>();
  const [edits, setEdits] = useState<Partial<Review>>({});
  const [pending, setPending] = useState<"file" | "lookup" | "save">();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const busy = pending !== undefined;
  const cuit = draft.cuit.replace(/\D/g, "");
  const fields = { ...reviewFields(initial, draft, result), ...edits };
  const canContinue =
    cuit.length === 11 &&
    (!isEncrypted(draft.privateKeyPem) || Boolean(draft.privateKeyPassphrase)) &&
    (draft.certificatePem?.trim() || (initial.configured && initial.hasCertificate)) &&
    (draft.privateKeyPem?.trim() || (initial.configured && initial.hasPrivateKey));
  const canSave =
    canContinue &&
    fields.issuerIvaCondition &&
    /^\d{1,5}$/.test(fields.pointOfSale) &&
    Number(fields.pointOfSale) > 0 &&
    (!result?.points || result.points.includes(Number(fields.pointOfSale)));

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
      ...draft,
      cuit,
      certificatePem: draft.certificatePem?.trim() || undefined,
      privateKeyPem: draft.privateKeyPem?.trim() || undefined,
    };
  }

  async function autofill() {
    if (busy || !canContinue) return;
    clearStatus();
    setPending("lookup");
    try {
      const next = await lookup({ data: credentials() });
      // Keep the previous taxpayer details on a failed retry. A failed WSFE
      // call leaves the selected number editable, without a stale option list.
      setResult({ ...next, persona: next.persona ?? result?.persona });
      // Preserve manual corrections and a valid selection when retrying a
      // failed service. Never carry an unavailable point into the new list.
      setEdits({
        ...edits,
        pointOfSale: selectPoint(next.points, fields.pointOfSale),
      });
      setReview(true);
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
      <CardHeader>
        <CardTitle>Configuración de ARCA</CardTitle>
        <CardDescription>
          {review
            ? `CUIT ${formatCuit(Number(cuit))} · ${environments.find((item) => item.value === draft.environment)?.label}`
            : "Usá el certificado y la clave privada del entorno elegido."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit}>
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
              {review ? (
                <>
                  <BillingReview
                    fields={fields}
                    result={result}
                    ticketHeader={ticketHeader}
                    busy={busy}
                    update={(changes) => {
                      clearStatus();
                      setEdits({ ...edits, ...changes });
                    }}
                  />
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
                      disabled={busy || !canContinue}
                      onClick={autofill}
                    >
                      {pending === "lookup" ? "Consultando…" : "Actualizar desde ARCA"}
                    </Button>
                    <Button type="submit" disabled={!canSave || busy}>
                      {pending === "save" ? "Guardando…" : "Guardar configuración"}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <Credentials
                    initial={initial}
                    draft={draft}
                    update={updateDraft}
                    busy={busy}
                    onReading={(reading) => setPending(reading ? "file" : undefined)}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" disabled={busy || !canContinue} onClick={autofill}>
                      {pending === "lookup" ? "Consultando…" : "Autocompletar desde ARCA"}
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
                  <FieldDescription>
                    Las credenciales se guardan al confirmar la configuración. La clave privada
                    guardada nunca se vuelve a mostrar.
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
