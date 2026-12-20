import { useRef, useState } from "react";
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

export const environments = [
  { label: "Homologación (pruebas)", value: "homologacion" },
  { label: "Producción", value: "production" },
] as const;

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
  const label = cert ? "Certificado" : "Clave privada";
  const uploadAction = saved ? "Reemplazar archivo" : "Elegir archivo";
  const alternateAction = value ? "Quitar" : paste ? "Usar archivo" : "Pegar PEM";

  async function read(file: File) {
    setError("");
    onReading(true);
    try {
      const pem = (await file.text()).trim();
      const valid = cert
        ? pem.startsWith("-----BEGIN CERTIFICATE-----")
        : /^-----BEGIN (?:RSA |ENCRYPTED )?PRIVATE KEY-----/.test(pem);
      if (!valid) {
        setError(
          cert ? "Elegí un certificado en formato PEM." : "Elegí una clave privada en formato PEM.",
        );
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
      {error ? <FieldError>{error}</FieldError> : null}
    </Field>
  );
}

export function isEncrypted(pem?: string): boolean {
  return Boolean(pem && /BEGIN ENCRYPTED PRIVATE KEY|Proc-Type:\s*4,ENCRYPTED/i.test(pem));
}

export function Credentials({
  initial,
  draft,
  update,
  busy,
  onReading,
}: {
  initial: Settings;
  draft: LookupInput;
  update: (changes: Partial<LookupInput>) => void;
  busy: boolean;
  onReading: (reading: boolean) => void;
}) {
  const [showPassword, setShowPassword] = useState(Boolean(draft.privateKeyPassphrase));
  const encrypted = isEncrypted(draft.privateKeyPem);
  const protectedKey = encrypted || showPassword;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="cuit">CUIT</FieldLabel>
          <Input
            id="cuit"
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
            disabled={busy}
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
        <PemField
          id="certificate"
          saved={initial.configured && initial.hasCertificate}
          value={draft.certificatePem}
          onReading={onReading}
          onChange={(certificatePem) => update({ certificatePem })}
        />
        <PemField
          id="privateKey"
          saved={initial.configured && initial.hasPrivateKey}
          value={draft.privateKeyPem}
          onReading={onReading}
          onChange={(privateKeyPem) => update({ privateKeyPem, privateKeyPassphrase: undefined })}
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
            onChange={(event) => update({ privateKeyPassphrase: event.target.value || undefined })}
          />
        ) : null}
      </Field>
    </>
  );
}
