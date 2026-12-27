import type { ArcaEnvironment, PadronPersonaResult } from "@arca-sdk/core";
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
import type { Review } from "./model";
import type { LookupResult } from "./server";
import { SetupStatus } from "./status";

const conditions = [
  { label: "Monotributo", value: "monotributo" },
  { label: "Responsable inscripto / Sociedad", value: "responsable_inscripto" },
] as const;

function RegistryDetails({ persona }: { persona: PadronPersonaResult }) {
  const regimes = persona.regimenes?.map((r) =>
    [r.id, r.descripcion, r.tipoRegimen === "1" ? "(retención)" : undefined]
      .filter(Boolean)
      .join(" "),
  );
  const attributes = persona.caracterizaciones?.map((c) =>
    [c.id, c.descripcion].filter(Boolean).join(" "),
  );
  return (
    <div className="text-sm">
      <p>
        {[persona.razonSocial || "Constancia de ARCA", persona.address, persona.estadoClave]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {regimes?.length || attributes?.length ? (
        <details className="mt-1 text-muted-foreground">
          <summary className="cursor-pointer">Ver datos del padrón</summary>
          {regimes?.length ? <p>Regímenes {regimes.join("; ")}</p> : null}
          {attributes?.length ? <p>Caracterizaciones {attributes.join("; ")}</p> : null}
        </details>
      ) : null}
    </div>
  );
}

export function BillingReview({
  environment,
  fields,
  update,
  result,
  ticketHeader,
  busy,
  refreshing,
}: {
  environment: ArcaEnvironment;
  fields: Review;
  update: (changes: Partial<Review>) => void;
  result?: LookupResult;
  ticketHeader: boolean;
  busy: boolean;
  refreshing?: boolean;
}) {
  const points = result?.points?.map((n) => ({
    label: String(n).padStart(5, "0"),
    value: String(n),
  }));
  return (
    <>
      {result?.pendingPadron ? (
        <SetupStatus title="Consultando el padrón de ARCA…">
          Podés completar los datos y guardar sin esperar. Tus cambios se conservan aunque ARCA
          responda más tarde.
        </SetupStatus>
      ) : !refreshing && result?.padronError ? (
        <SetupStatus
          waiting={false}
          title={environment === "homologacion" ? "Padrón de homologación" : "Padrón de ARCA"}
        >
          {result.padronError}
        </SetupStatus>
      ) : null}
      {result?.persona ? <RegistryDetails persona={result.persona} /> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        {ticketHeader ? (
          <>
            <Field>
              <FieldLabel htmlFor="businessName">Razón social (opcional)</FieldLabel>
              <Input
                id="businessName"
                value={fields.businessName}
                maxLength={80}
                onChange={(event) => update({ businessName: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="businessAddress">Domicilio fiscal (opcional)</FieldLabel>
              <Input
                id="businessAddress"
                value={fields.businessAddress}
                maxLength={160}
                onChange={(event) => update({ businessAddress: event.target.value })}
              />
            </Field>
          </>
        ) : null}
        <Field>
          <FieldLabel htmlFor="issuerIvaCondition">Condición frente al IVA</FieldLabel>
          <Select
            items={conditions}
            value={fields.issuerIvaCondition || null}
            disabled={busy}
            onValueChange={(value) => {
              if (value) update({ issuerIvaCondition: value });
            }}
          >
            <SelectTrigger id="issuerIvaCondition" className="w-full">
              <SelectValue placeholder="Elegí una condición" />
            </SelectTrigger>
            <SelectContent>
              {conditions.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription>
            Monotributo emite Factura C. Responsable inscripto emite Factura B y, a pedido, Factura
            A.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="pointOfSale">Punto de venta</FieldLabel>
          {result?.pointsError ? <FieldError>{result.pointsError}</FieldError> : null}
          {points?.length === 0 ? (
            <FieldError>
              {environment === "homologacion"
                ? "Ninguno de los puntos de venta que devolvió homologación está habilitado para CAE. Revisá los puntos y volvé a consultar con «Actualizar desde ARCA»."
                : "No hay puntos de venta habilitados para CAE. En ARCA, ingresá a «Administración de puntos de venta y domicilios», habilitá uno para facturación electrónica por Web Services y volvé a consultar."}
            </FieldError>
          ) : points ? (
            <>
              <Select
                items={points}
                value={fields.pointOfSale || null}
                disabled={busy}
                onValueChange={(value) => {
                  if (value) update({ pointOfSale: value });
                }}
              >
                <SelectTrigger id="pointOfSale" className="w-full">
                  <SelectValue placeholder="Elegí un punto de venta" />
                </SelectTrigger>
                <SelectContent>
                  {points.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription>
                {points.length === 1
                  ? "Es el único punto de venta habilitado para CAE."
                  : "Elegí el que vas a usar para facturar."}
              </FieldDescription>
            </>
          ) : (
            <>
              <div className="flex gap-2">
                <Input
                  id="pointOfSale"
                  inputMode="numeric"
                  maxLength={5}
                  placeholder={result?.manualTestPoint ? "Ej. 00001" : "Ej. 00003"}
                  value={fields.pointOfSale}
                  onChange={(event) => update({ pointOfSale: event.target.value })}
                />
                {environment === "homologacion" &&
                result?.manualTestPoint &&
                !fields.pointOfSale ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => update({ pointOfSale: "00001" })}
                  >
                    Usar 00001
                  </Button>
                ) : null}
              </div>
              {environment === "homologacion" && result?.manualTestPoint ? (
                <FieldDescription>
                  ARCA no devolvió puntos de venta en homologación. Ingresá tu punto de prueba o
                  probá con 00001.
                </FieldDescription>
              ) : null}
            </>
          )}
        </Field>
      </div>
      {fields.issuerIvaCondition === "responsable_inscripto" ? (
        <Field>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={fields.facturaALeyenda}
              onChange={(event) => update({ facturaALeyenda: event.target.checked })}
            />
            Factura A con leyenda "Operación sujeta a retención"
          </label>
          <FieldDescription>
            Marcar solo si ARCA autorizó a emitir Factura A únicamente bajo el régimen de retención
            (RG 1575/5477).
          </FieldDescription>
        </Field>
      ) : null}
      {ticketHeader ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium">
            Datos opcionales del ticket
          </summary>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="grossIncome">Ingresos Brutos</FieldLabel>
              <Input
                id="grossIncome"
                maxLength={40}
                value={fields.grossIncome}
                onChange={(event) => update({ grossIncome: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="activityStart">Inicio de actividades</FieldLabel>
              <Input
                id="activityStart"
                maxLength={20}
                value={fields.activityStart}
                placeholder="DD/MM/AAAA"
                onChange={(event) => update({ activityStart: event.target.value })}
              />
            </Field>
          </div>
        </details>
      ) : null}
    </>
  );
}
