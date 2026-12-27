import { useRef, useState } from "react";
import type { HostedCommand } from "@arca-sdk/portal/bridge";
import { Button } from "@arca-sdk/ui/components/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import { Textarea } from "@arca-sdk/ui/components/textarea";
import type { LookupInput } from "./server";
import type { Settings } from "./model";
import { PrepareRequest, RequestInstructions, type Enrollment } from "./enrollment";

export const environments = [
  { label: "Homologación (pruebas)", value: "homologacion" },
  { label: "Producción", value: "production" },
] as const;

export function certificateError(value?: string): string | undefined {
  const pem = value?.trim();
  if (!pem) return;
  if (pem.startsWith("-----BEGIN CERTIFICATE REQUEST-----")) {
    return "Esa es la solicitud. Cargá el certificado que te entregó ARCA.";
  }
  if (
    !pem.startsWith("-----BEGIN CERTIFICATE-----") ||
    !pem.endsWith("-----END CERTIFICATE-----")
  ) {
    return "Cargá el .crt de ARCA o pegá el certificado completo, incluidas la primera y la última línea.";
  }
}

function PemField({
  id,
  saved,
  value,
  onChange,
  onReading,
}: {
  id: "certificate" | "privateKey";
  saved: boolean;
  value?: string;
  onChange: (value?: string) => void;
  onReading: (reading: boolean) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [paste, setPaste] = useState(false);
  const [filename, setFilename] = useState("");
  const [error, setError] = useState("");
  const cert = id === "certificate";
  const message = error || (cert && certificateError(value));
  const label = cert ? "Certificado" : "Clave privada";
  const uploadAction = saved ? "Reemplazar archivo" : "Elegir archivo";
  const alternateAction = value ? "Quitar" : paste ? "Usar archivo" : "Pegar PEM";

  async function read(file: File) {
    setError("");
    onReading(true);
    try {
      const pem = (await file.text()).trim();
      if (!pem) {
        setError("El archivo está vacío.");
        return;
      }
      const problem = cert
        ? certificateError(pem)
        : !/^-----BEGIN (?:RSA |ENCRYPTED )?PRIVATE KEY-----/.test(pem) &&
          "Elegí una clave privada en formato PEM.";
      if (problem) {
        setError(problem);
        return;
      }
      setPaste(false);
      setFilename(file.name);
      onChange(pem);
    } catch {
      setError("No se pudo leer el archivo. Probá pegar el contenido.");
    } finally {
      onReading(false);
    }
  }

  return (
    <Field aria-labelledby={`${id}-label`}>
      <FieldLabel id={`${id}-label`} htmlFor={id}>
        {label} (PEM)
      </FieldLabel>
      <input
        ref={fileInput}
        hidden
        type="file"
        id={id}
        accept={cert ? ".pem,.crt,.cer" : ".pem,.key"}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void read(file);
        }}
      />
      {paste ? (
        <Textarea
          aria-label={label}
          autoComplete="off"
          spellCheck={false}
          className="max-h-40"
          placeholder={cert ? "-----BEGIN CERTIFICATE-----" : "-----BEGIN PRIVATE KEY-----"}
          value={value ?? ""}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : null}
      <div className="flex items-center gap-2">
        {value && !paste ? (
          <span className="min-w-0 flex-1 truncate text-sm">{filename || "PEM cargado"}</span>
        ) : !paste ? (
          <Button
            type="button"
            variant="outline"
            aria-label={`${uploadAction} — ${label}`}
            onClick={() => fileInput.current?.click()}
          >
            {uploadAction}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`${alternateAction} — ${label}`}
          onClick={() => {
            setError("");
            setFilename("");
            setPaste(!value && !paste);
            onChange(undefined);
          }}
        >
          {alternateAction}
        </Button>
      </div>
      {saved && !value ? (
        <FieldDescription>
          Se conserva {cert ? "el certificado guardado" : "la clave guardada"}.
        </FieldDescription>
      ) : null}
      {message ? <FieldError>{message}</FieldError> : null}
    </Field>
  );
}

export function isEncrypted(pem?: string): boolean {
  return Boolean(pem && /BEGIN ENCRYPTED PRIVATE KEY|Proc-Type:\s*4,ENCRYPTED/i.test(pem));
}

function HostedAccess({
  draft,
  submit,
}: {
  draft: LookupInput;
  submit: (command: HostedCommand) => void;
}) {
  const password = useRef<HTMLInputElement>(null);
  const [padron, setPadron] = useState(true);
  const [consent, setConsent] = useState(false);
  const { environment } = draft;
  const cuit = draft.cuit.replace(/[.\s-]/g, "");
  const production = environment === "production";

  function start() {
    const input = password.current;
    if (!input || !consent || !/^\d{11}$/.test(cuit) || !input.value) {
      input?.focus();
      return;
    }
    // Do not put the Clave Fiscal into React state, a saved draft or any query cache.
    const secret = input.value;
    input.value = "";
    setConsent(false);
    submit({ action: "connect", environment, cuit, password: secret, padron, consent: true });
  }

  return (
    <div className="grid gap-4" data-ph-no-capture="">
      <Field>
        <FieldLabel htmlFor="fiscal-password">Clave fiscal de ARCA</FieldLabel>
        <Input
          ref={password}
          id="fiscal-password"
          type="password"
          autoComplete="off"
          maxLength={256}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              start();
            }
          }}
        />
        <FieldDescription>
          Usá tu propio CUIT. Sur Uno recibe tu clave fiscal para iniciar sesión en ARCA una sola
          vez. No la guarda. Si preferís ingresar la clave solo en ARCA o representás a otra
          persona, elegí «Solicitar a mano».
        </FieldDescription>
      </Field>
      <div className="grid gap-3 text-sm">
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-1"
            checked={padron}
            onChange={(event) => {
              setPadron(event.target.checked);
              setConsent(false);
            }}
          />
          Consultar el padrón para completar mis datos fiscales.
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-1"
            checked={consent}
            onChange={(event) => setConsent(event.target.checked)}
          />
          <span>
            Autorizo a Sur Uno a crear un certificado en{" "}
            <strong>{production ? "producción" : "homologación (pruebas)"}</strong> y habilitar
            facturación electrónica{padron ? " y consulta de constancia de inscripción" : ""}. Los
            permisos quedan activos en ARCA. No se emitirá ninguna factura.
          </span>
        </label>
        <FieldDescription>
          Para recuperar una conexión interrumpida, guardamos una copia cifrada de la clave privada
          y el certificado hasta que guardes o descartes la solicitud, por un máximo de 24 horas.
        </FieldDescription>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!consent || !/^\d{11}$/.test(cuit)} onClick={start}>
          Conectar con ARCA
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            if (password.current) password.current.value = "";
            setConsent(false);
            submit({ action: "recover", environment });
          }}
        >
          Recuperar conexión
        </Button>
      </div>
    </div>
  );
}

export function Credentials({
  initial,
  enrollment,
  onEnrollment,
  onConnect,
  onHosted,
  draft,
  update,
  busy,
  onBusy,
}: {
  initial: Settings;
  enrollment?: Enrollment;
  onEnrollment: (value?: Enrollment) => void;
  onConnect?: () => void;
  onHosted?: (command: HostedCommand) => void;
  draft: LookupInput;
  update: (changes: Partial<LookupInput>) => void;
  busy: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const [showFiles, setShowFiles] = useState(Boolean(draft.certificatePem || draft.privateKeyPem));
  const [showPassword, setShowPassword] = useState(Boolean(draft.privateKeyPassphrase));
  const encrypted = isEncrypted(draft.privateKeyPem);
  const protectedKey = encrypted || showPassword;
  const request = enrollment === "prepare" ? undefined : enrollment;
  const automatic = !!(onConnect || onHosted);
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="cuit">CUIT</FieldLabel>
          <Input
            id="cuit"
            disabled={!!request}
            inputMode="numeric"
            placeholder="20-12345678-6"
            value={draft.cuit}
            onChange={(event) => update({ cuit: event.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="environment">Entorno</FieldLabel>
          <Select
            items={environments}
            value={draft.environment}
            disabled={busy || !!request}
            onValueChange={(environment) => {
              if (environment) update({ environment });
            }}
          >
            <SelectTrigger id="environment" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {environments.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
      {onConnect && !enrollment ? (
        <div className="grid justify-items-start gap-2">
          <Button type="button" onClick={onConnect}>
            Conectar con ARCA
          </Button>
          <FieldDescription>
            Podés dejar el CUIT vacío. Iniciá sesión en la ventana de ARCA y elegí el negocio si te
            lo pide. Antes de crear el certificado vas a revisar los permisos.
          </FieldDescription>
        </div>
      ) : null}
      {onHosted && !onConnect && !enrollment && !showFiles ? (
        <HostedAccess key={draft.environment + draft.cuit} draft={draft} submit={onHosted} />
      ) : null}
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {!enrollment ? (
          <>
            {automatic ? (
              <Button
                type="button"
                variant="outline"
                aria-expanded={showFiles}
                onClick={() => setShowFiles(!showFiles)}
              >
                {showFiles
                  ? onHosted
                    ? "Conexión automática"
                    : "Ocultar archivos"
                  : "Usar mis archivos"}
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={() => onEnrollment("prepare")}>
              {automatic
                ? "Solicitar a mano"
                : initial.configured
                  ? "Solicitar otro certificado"
                  : "Necesito un certificado"}
            </Button>
          </>
        ) : null}
        <a
          href="https://sur.uno/guias/certificado-arca/"
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-4"
        >
          Guía paso a paso
        </a>
      </div>
      {enrollment === "prepare" ? (
        <PrepareRequest
          draft={draft}
          onChange={(value) => {
            if (!value) setShowFiles(true);
            onEnrollment(value);
          }}
          busy={busy}
          onBusy={onBusy}
        />
      ) : request ? (
        <>
          <RequestInstructions
            request={request}
            environment={draft.environment}
            onDiscard={() => onEnrollment()}
          />
          <PemField
            id="certificate"
            saved={false}
            value={request.certificatePem}
            onReading={onBusy}
            onChange={(certificatePem) => onEnrollment({ ...request, certificatePem })}
          />
        </>
      ) : automatic && !showFiles ? null : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <PemField
              id="certificate"
              saved={initial.configured && initial.hasCertificate}
              value={draft.certificatePem}
              onReading={onBusy}
              onChange={(certificatePem) => update({ certificatePem })}
            />
            <PemField
              id="privateKey"
              saved={initial.configured && initial.hasPrivateKey}
              value={draft.privateKeyPem}
              onReading={onBusy}
              onChange={(privateKeyPem) =>
                update({ privateKeyPem, privateKeyPassphrase: undefined })
              }
            />
          </div>
          <Field>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={protectedKey}
                disabled={encrypted}
                onChange={(event) => {
                  setShowPassword(event.target.checked);
                  update({ privateKeyPassphrase: undefined });
                }}
              />
              Mi clave privada tiene contraseña
            </label>
            {protectedKey ? (
              <Input
                type="password"
                aria-label="Contraseña de la clave privada"
                placeholder="Contraseña de la clave privada"
                autoComplete="off"
                value={draft.privateKeyPassphrase ?? ""}
                onChange={(event) =>
                  update({ privateKeyPassphrase: event.target.value || undefined })
                }
              />
            ) : null}
          </Field>
        </>
      )}
    </>
  );
}
