import { useState } from "react";
import type { CertificateRequest } from "@arca-sdk/core/certificate";
import { Button } from "@arca-sdk/ui/components/button";
import { DiscardChangesDialog } from "@arca-sdk/ui/components/discard-changes-dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import { Textarea } from "@arca-sdk/ui/components/textarea";
import type { LookupInput } from "./server";

export type Enrollment =
  | "prepare"
  | (CertificateRequest & {
      certificatePem?: string;
      portal?: { alias: string; padron: boolean; warning?: string; hosted?: boolean };
    });

// Keep the manual draft intact if the user backs out. Never combine a new key
// with a previously entered certificate or password, or send the CSR to the app.
export function activeDraft(draft: LookupInput, enrollment?: Enrollment): LookupInput {
  if (!enrollment) return draft;
  const { cuit, environment } = draft;
  if (enrollment === "prepare") return { cuit, environment };
  const { privateKeyPem, certificatePem } = enrollment;
  return { cuit, environment, privateKeyPem, certificatePem };
}

export function PrepareRequest({
  draft,
  onChange,
  busy,
  onBusy,
}: {
  draft: LookupInput;
  onChange: (value?: Enrollment) => void;
  busy: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const [organization, setOrganization] = useState("");
  const [error, setError] = useState("");

  async function generate() {
    setError("");
    onBusy(true);
    try {
      const { generateCertificateRequest } = await import("@arca-sdk/core/certificate");
      onChange(await generateCertificateRequest({ cuit: draft.cuit, organization }));
    } catch (cause) {
      setError(
        cause instanceof Error && "_tag" in cause && cause._tag === "ArcaConfigurationError"
          ? "Revisá los 11 dígitos del CUIT y el nombre del titular."
          : "No se pudo generar la solicitud. Usá una conexión HTTPS y un navegador actualizado.",
      );
    } finally {
      onBusy(false);
    }
  }

  return (
    <Field>
      <FieldLabel htmlFor="certificate-owner">Nombre y apellido o razón social</FieldLabel>
      <Input
        id="certificate-owner"
        value={organization}
        maxLength={64}
        onChange={(event) => setOrganization(event.target.value)}
      />
      <FieldDescription>
        {draft.environment === "production"
          ? "Usá los datos del titular del certificado. Si facturás por una sociedad, usá el CUIT y la razón social de la sociedad."
          : "Para pruebas, usá el CUIT y el nombre de la persona que inicia sesión en WSASS."}{" "}
        Tu navegador va a crear la clave privada y la solicitud para ARCA.
      </FieldDescription>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={busy || !organization.trim() || !draft.cuit.trim()}
          onClick={generate}
        >
          {busy ? "Generando…" : "Generar solicitud"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => onChange()}>
          Usar mis archivos
        </Button>
      </div>
      {error ? <FieldError>{error}</FieldError> : null}
    </Field>
  );
}

function download(name: string, pem: string) {
  const url = URL.createObjectURL(new Blob([pem], { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function CopyRequest({ csr }: { csr: string }) {
  const [status, setStatus] = useState<"copied" | "manual">();
  async function copy() {
    try {
      await navigator.clipboard.writeText(csr);
      setStatus("copied");
    } catch {
      setStatus("manual");
    }
  }
  return (
    <div className="grid justify-items-start gap-2">
      <Button type="button" variant="outline" onClick={copy}>
        Copiar solicitud
      </Button>
      {status === "copied" ? <span role="status">Solicitud copiada.</span> : null}
      {status === "manual" ? (
        <>
          <p>Copiá la solicitud completa, desde BEGIN hasta la última línea inclusive.</p>
          <Textarea
            aria-label="Solicitud para WSASS"
            readOnly
            value={csr}
            onFocus={(e) => e.target.select()}
          />
        </>
      ) : null}
    </div>
  );
}

export function RequestInstructions({
  request,
  environment,
  onDiscard,
}: {
  request: Exclude<Enrollment, "prepare">;
  environment: LookupInput["environment"];
  onDiscard: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const production = environment === "production";
  const name = production ? "arca-produccion" : "arca-pruebas";
  return (
    <div className="grid gap-3 rounded-lg border p-4 text-sm">
      <p role="status" className="font-medium">
        {request.portal && request.certificatePem
          ? "Certificado y clave privada cargados"
          : "La clave privada ya está lista"}
      </p>
      <p>
        {request.portal?.hosted
          ? "Guardá la configuración o descargá la clave antes de que venza la copia de recuperación de 24 horas. Descartarla no revoca el certificado en ARCA."
          : "Mantené esta pestaña abierta hasta guardar. Si la recargás, vas a perder la clave."}
      </p>
      <details>
        <summary className="cursor-pointer underline underline-offset-4">
          Guardar una copia de la clave
        </summary>
        <p className="my-2">
          El archivo .key se descarga sin contraseña. Guardalo en un lugar seguro. Nunca lo subas a
          ARCA.
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={() => download(name + ".key", request.privateKeyPem)}
        >
          Descargar clave privada
        </Button>
      </details>
      {request.portal ? (
        <>
          <p>
            Alias en ARCA <strong>{request.portal.alias}</strong>
          </p>
          {request.portal.warning ? <FieldError>{request.portal.warning}</FieldError> : null}
          {!request.certificatePem ? (
            <p>
              Usá el certificado de ese alias con esta clave. Si ARCA no creó el alias, descartá
              esta solicitud antes de empezar otra.
            </p>
          ) : null}
        </>
      ) : (
        <ol className="grid list-decimal gap-3 pl-5">
          <li>
            <p className="mb-2">
              {production
                ? "Descargá la solicitud para presentarla en ARCA."
                : "Copiá la solicitud para pegarla en WSASS."}
            </p>
            {production ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => download(name + ".csr", request.csrPem)}
              >
                Descargar solicitud (.csr)
              </Button>
            ) : (
              <CopyRequest csr={request.csrPem} />
            )}
          </li>
          <li>
            <a
              href="https://auth.afip.gob.ar/contribuyente_/login.xhtml"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium underline underline-offset-4"
            >
              Iniciá sesión en ARCA
            </a>{" "}
            con tu clave fiscal.{" "}
            {production ? (
              <>
                Abrí <strong>Administración de Certificados Digitales</strong>, elegí el titular y
                usá <strong>Agregar alias</strong>. Poné un nombre, subí el .csr y descargá el .crt
                desde <strong>Ver</strong>.
              </>
            ) : (
              <>
                En <strong>WSASS → Nuevo certificado</strong>, elegí un alias y pegá la solicitud.
                Presioná <strong>Crear DN y obtener certificado</strong> y copiá el certificado
                completo.
              </>
            )}
          </li>
          <li>
            {production ? (
              <>
                En <strong>Administrador de Relaciones de Clave Fiscal → Nueva relación</strong>,
                elegí <strong>ARCA → Web Services → Facturación Electrónica</strong> (wsfe).
                Seleccioná el alias como computador fiscal y confirmá.
              </>
            ) : (
              <>
                En <strong>Crear autorización a servicio</strong>, elegí el alias, el CUIT
                representado y <strong>wsfe</strong>. Confirmá la autorización.
              </>
            )}{" "}
            Para autocompletar datos del padrón, repetí el paso con{" "}
            <strong>Constancia de Inscripción</strong>.
          </li>
          <li>
            {production
              ? "Cargá el .crt acá abajo."
              : "Elegí Pegar PEM y pegá el certificado acá abajo."}{" "}
            La clave se completa sola.
          </li>
        </ol>
      )}
      <div>
        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirm(true)}>
          Descartar solicitud y clave
        </Button>
        <DiscardChangesDialog
          open={confirm}
          onOpenChange={setConfirm}
          itemName="Solicitud y clave privada"
          onDiscard={onDiscard}
        />
      </div>
    </div>
  );
}
