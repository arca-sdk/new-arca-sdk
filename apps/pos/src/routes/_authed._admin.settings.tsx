import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { convexQuery, useConvexMutation } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { Trash2, Undo2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import {
  catalogExample,
  catalogExamples,
  catalogPrefixes,
  describeScan,
  isScaleAmountKey,
  planScaleMigration,
  predecessorOf,
  successorOf,
  templateConflicts,
  templateHeader,
  validateScaleTemplate,
  type ScaleTemplate,
} from "#/lib/barcodes";
import {
  MAX_DEPARTMENT_KEY_LENGTH,
  MAX_DEPARTMENT_NAME_LENGTH,
  normalizeDepartmentKey,
  validateDepartment,
  validateDepartments,
  type Department,
} from "#/lib/departments";
import { DEFAULT_IVA_RATE_ID, IVA_RATES } from "@arca-sdk/core/invoice";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@arca-sdk/ui/components/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import { Textarea } from "@arca-sdk/ui/components/textarea";
import type { PadronPersonaResult } from "@arca-sdk/core";
import { PrinterSettingsCard } from "@arca-sdk/print/components/printer-settings";
import { settingsQueryOptions } from "#/lib/queries";
import { checkService, lookupCuit, saveSettings } from "#/server/functions";

export const Route = createFileRoute("/_authed/_admin/settings")({
  component: SettingsPage,
});

const environmentItems = [
  { label: "Homologación (pruebas)", value: "homologacion" },
  { label: "Producción", value: "production" },
];

const issuerConditionItems = [
  { label: "Monotributo", value: "monotributo" },
  {
    label: "Responsable Inscripto / Sociedad",
    value: "responsable_inscripto",
  },
];

function SettingsPage() {
  const { isAdmin } = Route.useRouteContext();
  const { data: settings } = useQuery(settingsQueryOptions);

  if (!settings) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }

  return (
    <div className="flex flex-col gap-8">
      {/* The printer and the register's keys are the cashier's to set up; the
          credentials every receipt is issued with are the owner's (saveConfig
          enforces it). */}
      {isAdmin ? (
        <SettingsForm
          key={settings.configured ? "configured" : "empty"}
          initial={settings}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          Los datos de ARCA del negocio los cambia un administrador.
        </p>
      )}
      {settings.configured ? <ServiceCheck /> : null}
      <PrinterSettingsCard />
      {/* Templates and department keys live in Convex, read with the Clerk identity. */}
      <Authenticated>
        <DepartmentsCard
          withIvaRate={
            settings.configured &&
            settings.issuerIvaCondition === "responsable_inscripto"
          }
        />
        <ScanErrorDialogCard />
        <ScaleTemplatesCard />
      </Authenticated>
    </div>
  );
}

type SettingsData =
  | { configured: false }
  | {
      configured: true;
      cuit: number;
      environment: "production" | "homologacion";
      pointOfSale: number;
      issuerIvaCondition: "monotributo" | "responsable_inscripto";
      facturaALeyenda: boolean;
      hasCertificate: boolean;
      hasPrivateKey: boolean;
      businessName?: string;
      businessAddress?: string;
      grossIncome?: string;
      activityStart?: string;
    };

/**
 * Raw régimen/caracterización entries from the padrón lookup. ARCA does not
 * publish these id catalogs, so they are surfaced verbatim to let the emitter
 * spot the RG 5477 (A con leyenda "operación sujeta a retención") markers.
 */
function padronDiagnostics(data: PadronPersonaResult): string | undefined {
  const parts: string[] = [];
  if (data.regimenes && data.regimenes.length > 0) {
    const items = data.regimenes.map((r) =>
      [r.id, r.descripcion, r.tipoRegimen === "1" ? "(retención)" : undefined]
        .filter((part) => part !== undefined)
        .join(" "),
    );
    parts.push(`Regímenes: ${items.join("; ")}`);
  }
  if (data.caracterizaciones && data.caracterizaciones.length > 0) {
    const items = data.caracterizaciones.map((c) =>
      [c.id, c.descripcion].filter((part) => part !== undefined).join(" "),
    );
    parts.push(`Caracterizaciones: ${items.join("; ")}`);
  }
  return parts.length > 0 ? parts.join(". ") : undefined;
}

function SettingsForm({ initial }: { initial: SettingsData }) {
  const queryClient = useQueryClient();
  const configured = initial.configured;

  const [cuit, setCuit] = useState(
    configured ? String(initial.cuit) : "",
  );
  const [environment, setEnvironment] = useState<"production" | "homologacion">(
    configured ? initial.environment : "homologacion",
  );
  const [pointOfSale, setPointOfSale] = useState(
    configured ? String(initial.pointOfSale) : "1",
  );
  const [issuerIvaCondition, setIssuerIvaCondition] = useState<
    "monotributo" | "responsable_inscripto"
  >(configured ? initial.issuerIvaCondition : "monotributo");
  const [facturaALeyenda, setFacturaALeyenda] = useState(
    configured ? initial.facturaALeyenda : false,
  );
  const [certificatePem, setCertificatePem] = useState("");
  const [privateKeyPem, setPrivateKeyPem] = useState("");
  const [privateKeyPassphrase, setPrivateKeyPassphrase] = useState("");
  const [businessName, setBusinessName] = useState(
    configured ? (initial.businessName ?? "") : "",
  );
  const [businessAddress, setBusinessAddress] = useState(
    configured ? (initial.businessAddress ?? "") : "",
  );
  const [grossIncome, setGrossIncome] = useState(
    configured ? (initial.grossIncome ?? "") : "",
  );
  const [activityStart, setActivityStart] = useState(
    configured ? (initial.activityStart ?? "") : "",
  );

  const mutation = useMutation({
    mutationFn: () =>
      saveSettings({
        data: {
          cuit: Number(cuit.replace(/\D/g, "")),
          environment,
          pointOfSale: Number(pointOfSale),
          issuerIvaCondition,
          // Only meaningful for a responsable inscripto; cleared otherwise.
          facturaALeyenda:
            issuerIvaCondition === "responsable_inscripto" && facturaALeyenda
              ? true
              : undefined,
          businessName: businessName.trim() || undefined,
          businessAddress: businessAddress.trim() || undefined,
          grossIncome: grossIncome.trim() || undefined,
          activityStart: activityStart.trim() || undefined,
          certificatePem: certificatePem.trim() || undefined,
          privateKeyPem: privateKeyPem.trim() || undefined,
          privateKeyPassphrase: privateKeyPassphrase || undefined,
        },
      }),
    onSuccess: () => {
      setCertificatePem("");
      setPrivateKeyPem("");
      setPrivateKeyPassphrase("");
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
    },
  });

  // The padrón lookup runs with the SAVED certificate/key on the server, so
  // it is only offered once the credentials are stored.
  const canLookup =
    configured && initial.hasCertificate && initial.hasPrivateKey;
  const lookup = useMutation({
    mutationFn: () => lookupCuit({ data: { cuit } }),
    onSuccess: (persona) => {
      if (!persona.found) return;
      if (persona.razonSocial) setBusinessName(persona.razonSocial);
      if (persona.address) setBusinessAddress(persona.address);
      if (persona.ivaCondition) setIssuerIvaCondition(persona.ivaCondition);
    },
  });

  const lookupDiagnostics =
    lookup.data?.found === true ? padronDiagnostics(lookup.data) : undefined;

  const cuitDigits = cuit.replace(/\D/g, "");
  const canSave =
    cuitDigits.length === 11 &&
    Number(pointOfSale) > 0 &&
    (configured || (certificatePem.trim() !== "" && privateKeyPem.trim() !== ""));

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSave || mutation.isPending) return;
    mutation.mutate();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Configuración de ARCA</CardTitle>
        <CardDescription>
          Credenciales y parámetros de emisión. La clave privada nunca se
          vuelve a mostrar una vez guardada.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit}>
          <FieldGroup>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field>
                <FieldLabel htmlFor="cuit">CUIT</FieldLabel>
                <Input
                  id="cuit"
                  inputMode="numeric"
                  placeholder="20123456789"
                  value={cuit}
                  onChange={(event) => {
                    setCuit(event.target.value);
                    // The lookup result describes the previous CUIT.
                    lookup.reset();
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => lookup.mutate()}
                  disabled={
                    !canLookup || cuitDigits.length !== 11 || lookup.isPending
                  }
                >
                  {lookup.isPending
                    ? "Consultando…"
                    : "Autocompletar desde ARCA"}
                </Button>
                {!canLookup ? (
                  <FieldDescription>
                    Autocompletar requiere el certificado y la clave ya
                    guardados.
                  </FieldDescription>
                ) : null}
                {lookup.isError ? (
                  <p className="text-sm text-destructive">
                    {(lookup.error as Error).message}
                  </p>
                ) : null}
                {lookup.data && !lookup.data.found ? (
                  <p className="text-sm text-destructive">
                    {lookup.data.error ??
                      "No se encontró constancia para ese CUIT."}
                  </p>
                ) : null}
                {lookup.data?.found ? (
                  <FieldDescription>
                    Datos de {lookup.data.razonSocial ?? "ARCA"} cargados
                    desde el padrón
                    {lookup.data.estadoClave
                      ? ` (clave ${lookup.data.estadoClave})`
                      : ""}
                    .
                  </FieldDescription>
                ) : null}
                {lookupDiagnostics ? (
                  <FieldDescription>{lookupDiagnostics}</FieldDescription>
                ) : null}
              </Field>
              <Field>
                <FieldLabel>Entorno</FieldLabel>
                <Select
                  items={environmentItems}
                  value={environment}
                  onValueChange={(value) =>
                    setEnvironment(value as "production" | "homologacion")
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {environmentItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="pointOfSale">Punto de venta</FieldLabel>
                <Input
                  id="pointOfSale"
                  inputMode="numeric"
                  placeholder="1"
                  value={pointOfSale}
                  onChange={(event) => setPointOfSale(event.target.value)}
                />
              </Field>
            </div>

            <Field>
              <FieldLabel>Condición frente al IVA</FieldLabel>
              <Select
                items={issuerConditionItems}
                value={issuerIvaCondition}
                onValueChange={(value) =>
                  setIssuerIvaCondition(
                    value as "monotributo" | "responsable_inscripto",
                  )
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {issuerConditionItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription>
                Monotributo emite Factura C; Responsable Inscripto / Sociedad
                emite Factura B y, a pedido, Factura A.
              </FieldDescription>
            </Field>

            {issuerIvaCondition === "responsable_inscripto" ? (
              <Field>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={facturaALeyenda}
                    onChange={(event) =>
                      setFacturaALeyenda(event.target.checked)
                    }
                  />
                  Factura A con leyenda "Operación sujeta a retención"
                </label>
                <FieldDescription>
                  Marcar solo si ARCA autorizó a emitir Factura A únicamente
                  bajo el régimen de retención (RG 1575/5477); se emiten
                  comprobantes tipo 51 con la leyenda impresa.
                </FieldDescription>
              </Field>
            ) : null}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="businessName">Razón social</FieldLabel>
                <Input
                  id="businessName"
                  placeholder="Su Empresa S.A."
                  value={businessName}
                  onChange={(event) => setBusinessName(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="businessAddress">Domicilio</FieldLabel>
                <Input
                  id="businessAddress"
                  placeholder="Dirección 1234, Localidad - Provincia"
                  value={businessAddress}
                  onChange={(event) => setBusinessAddress(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="grossIncome">
                  Ingresos Brutos (opcional)
                </FieldLabel>
                <Input
                  id="grossIncome"
                  placeholder="27111111112"
                  value={grossIncome}
                  onChange={(event) => setGrossIncome(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="activityStart">
                  Inicio de actividades (opcional)
                </FieldLabel>
                <Input
                  id="activityStart"
                  placeholder="15/03/2005"
                  value={activityStart}
                  onChange={(event) => setActivityStart(event.target.value)}
                />
                <FieldDescription>
                  Estos datos se imprimen en el encabezado del ticket térmico.
                </FieldDescription>
              </Field>
            </div>

            <Field>
              <FieldLabel htmlFor="certificate">
                Certificado (PEM)
                {configured && initial.hasCertificate ? " — configurado" : ""}
              </FieldLabel>
              <Textarea
                id="certificate"
                rows={6}
                spellCheck={false}
                placeholder={
                  configured && initial.hasCertificate
                    ? "Dejar vacío para conservar el certificado guardado"
                    : "-----BEGIN CERTIFICATE-----"
                }
                value={certificatePem}
                onChange={(event) => setCertificatePem(event.target.value)}
                className="font-mono text-xs"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="privateKey">
                Clave privada (PEM)
                {configured && initial.hasPrivateKey ? " — configurada" : ""}
              </FieldLabel>
              <Textarea
                id="privateKey"
                rows={6}
                spellCheck={false}
                placeholder={
                  configured && initial.hasPrivateKey
                    ? "Dejar vacío para conservar la clave guardada"
                    : "-----BEGIN PRIVATE KEY-----"
                }
                value={privateKeyPem}
                onChange={(event) => setPrivateKeyPem(event.target.value)}
                className="font-mono text-xs"
              />
              <FieldDescription>
                Solo escritura: se guarda pero nunca se vuelve a mostrar.
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="passphrase">
                Passphrase de la clave (opcional)
              </FieldLabel>
              <Input
                id="passphrase"
                type="password"
                autoComplete="off"
                value={privateKeyPassphrase}
                onChange={(event) =>
                  setPrivateKeyPassphrase(event.target.value)
                }
              />
            </Field>

            <div className="flex items-center gap-3">
              <Button type="submit" disabled={!canSave || mutation.isPending}>
                {mutation.isPending ? "Guardando…" : "Guardar"}
              </Button>
              {mutation.isSuccess ? (
                <span className="text-sm text-emerald-600 dark:text-emerald-400">
                  Configuración guardada.
                </span>
              ) : null}
              {mutation.isError ? (
                <span className="text-sm text-destructive">
                  {(mutation.error as Error).message}
                </span>
              ) : null}
            </div>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

function ServiceCheck() {
  const mutation = useMutation({
    mutationFn: () => checkService(),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Estado del servicio</CardTitle>
        <CardDescription>
          FEDummy: verifica los servidores de ARCA sin autenticación.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div>
          <Button
            variant="outline"
            onClick={() => mutation.mutate()}
            disabled={mutation.isPending}
          >
            {mutation.isPending ? "Consultando…" : "Probar conexión"}
          </Button>
        </div>
        {mutation.isError ? (
          <p className="text-sm text-destructive">
            {(mutation.error as Error).message}
          </p>
        ) : null}
        {mutation.data ? (
          <dl className="grid grid-cols-3 gap-2 text-sm">
            <div>
              <dt className="text-muted-foreground">AppServer</dt>
              <dd className="font-mono">{mutation.data.appServer}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">DbServer</dt>
              <dd className="font-mono">{mutation.data.dbServer}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">AuthServer</dt>
              <dd className="font-mono">{mutation.data.authServer}</dd>
            </div>
          </dl>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ScaleTemplatesCard() {
  const { data: saved } = useQuery(
    convexQuery(api.settings.getScaleTemplates, {}),
  );
  // Waited for like the layouts: a form shown before it could save a
  // layout that strands them without the warning (PricelessProductsWarning).
  const { data: priceless } = useQuery(
    convexQuery(api.products.listProductsWithoutPrice, {}),
  );
  if (!saved || !priceless) return null;
  return <ScaleTemplatesForm saved={saved} priceless={priceless} />;
}

/** An article without a price, as products.listProductsWithoutPrice lists it. */
interface PricelessProduct {
  barcode: string;
  name: string;
}

interface TemplateRow {
  template: string;
  amountDecimals: string;
  quantityDecimals: string;
  /** Set by a migration (see ScaleMigrationDialog); kept through edits. */
  catalogPrefix?: string;
  formerHeaders?: string[];
  replaces?: string;
}

function toRow(template: ScaleTemplate): TemplateRow {
  return {
    template: template.template,
    amountDecimals: String(template.amountDecimals),
    quantityDecimals: String(template.quantityDecimals),
    ...migrationFields(template),
  };
}

function fromRow(row: TemplateRow): ScaleTemplate {
  return {
    template: row.template.trim().toUpperCase(),
    amountDecimals: Number(row.amountDecimals),
    quantityDecimals: Number(row.quantityDecimals),
    ...migrationFields(row),
  };
}

const BLANK_TEMPLATE_ROW: TemplateRow = {
  template: "",
  amountDecimals: "0",
  quantityDecimals: "0",
};

/**
 * Why `template` can't be saved in place of the saved layout `own` (or
 * added, without one), or undefined: its own problem or a repeated layout.
 */
function scaleRowProblem(
  template: ScaleTemplate,
  saved: readonly ScaleTemplate[],
  own?: string,
): string | undefined {
  const problem = validateScaleTemplate(template);
  if (problem) return problem;
  if (
    template.template !== own &&
    saved.some((t) => t.template === template.template)
  ) {
    return `La plantilla ${template.template} ya está cargada.`;
  }
  return undefined;
}

/**
 * The saved layouts without `removed`. Removing the old layout of a
 * migration ends it, so the new layout drops its link (the server rejects
 * a link left dangling).
 */
function withoutTemplate(
  saved: readonly ScaleTemplate[],
  removed: string,
): ScaleTemplate[] {
  return saved
    .filter((t) => t.template !== removed)
    .map(({ replaces, ...t }) =>
      replaces === undefined || replaces === removed ? t : { ...t, replaces },
    );
}

/** `record` without `key`. */
function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _omitted, ...rest } = record;
  return rest;
}

/**
 * `edits` with `patch` typed into the saved row `original`, kept under `id`.
 * Only the fields that differ from it are kept: one typed back is no edit,
 * and the rest keep following the saved row, so saving the edit doesn't
 * undo a change saved meanwhile (from another device) to another field.
 */
function withEdit<Row extends object>(
  edits: Record<string, Partial<Row>>,
  id: string,
  original: Row,
  patch: Partial<Row>,
): Record<string, Partial<Row>> {
  const typed: Partial<Row> = { ...edits[id], ...patch };
  const differing = Object.fromEntries(
    Object.entries(typed).filter(
      ([field, value]) => original[field as keyof Row] !== value,
    ),
  ) as Partial<Row>;
  const rest = omitKey(edits, id);
  return Object.keys(differing).length === 0
    ? rest
    : { ...rest, [id]: differing };
}

/** The optional migration fields, only when set (Convex rejects undefined). */
function migrationFields({
  catalogPrefix,
  formerHeaders,
  replaces,
}: Pick<ScaleTemplate, "catalogPrefix" | "formerHeaders" | "replaces">) {
  return {
    ...(catalogPrefix === undefined ? {} : { catalogPrefix }),
    ...(formerHeaders === undefined ? {} : { formerHeaders }),
    ...(replaces === undefined ? {} : { replaces }),
  };
}

const amountDecimalsItems = ["0", "1", "2"].map((value) => ({
  value,
  label: value,
}));
const quantityDecimalsItems = ["0", "1", "2", "3"].map((value) => ({
  value,
  label: value,
}));

/**
 * The columns of a layout row, the new one included. The buttons get a
 * fixed width so the fields line up whatever each row shows there.
 */
const SCALE_ROW_GRID =
  "grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem_8rem_9rem] sm:items-end";

function OptionSelect({
  items,
  value,
  onChange,
  ariaLabel,
  disabled,
}: {
  items: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <Select
      items={items}
      value={value}
      onValueChange={(next) => onChange(next as string)}
      disabled={disabled}
    >
      <SelectTrigger className="w-full" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Editor for the scale label layouts (see src/lib/barcodes.ts). Each row
 * mirrors one entry of the scale's "Configuración EAN-13" menu. Every
 * action saves on its own: adding a layout, an edited row's Guardar,
 * removing one (ScaleRemovalDialog) and migrating one (ScaleMigrationDialog).
 * An edit is kept under the saved layout it edits until saved or undone, so
 * saving another row leaves it as typed.
 */
function ScaleTemplatesForm({
  saved,
  priceless,
}: {
  saved: ScaleTemplate[];
  priceless: PricelessProduct[];
}) {
  /** Unsaved edits, by the saved layout they edit (see withEdit). */
  const [edits, setEdits] = useState<Record<string, Partial<TemplateRow>>>(
    {},
  );
  /** The layout being typed to be added. */
  const [draft, setDraft] = useState<TemplateRow>(BLANK_TEMPLATE_ROW);
  /** The saved layout being migrated to a new one. */
  const [migrating, setMigrating] = useState<string>();
  /** The saved layout whose removal is being confirmed. */
  const [removing, setRemoving] = useState<string>();
  const saveTemplates = useConvexMutation(api.settings.saveScaleTemplates);
  const add = useMutation({
    mutationFn: (templates: ScaleTemplate[]) => saveTemplates({ templates }),
  });
  /** Saves the edit of the saved layout `row`, named so that row shows it. */
  const saveRow = useMutation({
    mutationFn: ({ templates }: { row: string; templates: ScaleTemplate[] }) =>
      saveTemplates({ templates }),
  });
  // Each save sends the saved list with its own change, so a second one
  // sent before the first lands would undo the first. Removing and
  // migrating wait too: their dialogs save on their own.
  const saving = add.isPending || saveRow.isPending;

  const rows = saved.map((template) => {
    const original = toRow(template);
    const row = { ...original, ...edits[template.template] };
    // Compared as rows: Convex hands back the saved objects with sorted keys.
    const edited = JSON.stringify(row) !== JSON.stringify(original);
    const parsed = edited ? fromRow(row) : template;
    return {
      template,
      row,
      parsed,
      /** What saving this row stores. */
      list: saved.map((t) => (t === template ? parsed : t)),
      edited,
      problem: edited
        ? scaleRowProblem(parsed, saved, template.template)
        : undefined,
    };
  });
  const added = fromRow(draft);
  const addProblem = scaleRowProblem(added, saved);
  // The layouts as they'd be once every change that can be saved is. Each
  // conflict one save makes is in there, so none is missed by showing them
  // all together under the list.
  const pending = [
    ...rows.map((r) => (r.problem === undefined ? r.parsed : r.template)),
    ...(addProblem === undefined ? [added] : []),
  ];
  // Layouts that read some label differently: first match wins, so the
  // lower one loses those labels. A warning, not an error, since it may be
  // on purpose (a superset layout below a stricter one).
  const conflicts = templateConflicts(pending);
  const migratingFrom = saved.find((t) => t.template === migrating);
  const removingTemplate = saved.find((t) => t.template === removing);

  function update(template: ScaleTemplate, patch: Partial<TemplateRow>) {
    setEdits((current) =>
      withEdit(current, template.template, toRow(template), patch),
    );
  }

  function undo(template: ScaleTemplate) {
    setEdits((current) => omitKey(current, template.template));
  }

  /** The layout's place in a migration, if any: shown under its fields. */
  function migrationNote(template: ScaleTemplate): string | undefined {
    const successor = successorOf(template, saved);
    if (successor) {
      return `Migrada a ${successor.template}. No se edita: quitala cuando no queden etiquetas viejas en góndola.`;
    }
    const prefixes = catalogPrefixes(template);
    const catalogNote =
      prefixes.length > 1
        ? `los artículos van con la cabecera ${prefixes.join(" o ")} (por ejemplo ${catalogExamples(template)})`
        : undefined;
    const predecessor = predecessorOf(template, saved);
    if (predecessor) {
      return `Reemplaza a ${predecessor.template}${catalogNote ? `; ${catalogNote}` : ""}. No se edita mientras dure la migración.`;
    }
    return catalogNote && `En el catálogo ${catalogNote}.`;
  }

  /** Whether the saved layout is one side of a migration in progress. */
  function inMigration(template: ScaleTemplate): boolean {
    return (
      successorOf(template, saved) !== undefined ||
      predecessorOf(template, saved) !== undefined
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Balanza con etiquetas</CardTitle>
        <CardDescription>
          Plantillas del código EAN-13 que imprime la balanza (menú
          &ldquo;Configuración EAN-13&rdquo;), tal como las muestra el equipo:
          12 caracteres donde los dígitos son fijos, P es el código PLU del
          artículo, I el importe total y C la cantidad (kg o unidades); el
          dígito de control no se escribe. En el catálogo el artículo se carga
          con la cabecera más el PLU (por ejemplo, con la plantilla
          200PPPIIII00 el PLU 209 es el código 200209). Al escanear una
          etiqueta, el precio de la línea sale del importe impreso (con los
          decimales indicados) o, si la plantilla lleva cantidad, del precio
          por kilo del catálogo multiplicado por la cantidad. Para cambiar la
          configuración de la balanza sin reimprimir las etiquetas que ya
          están en góndola, usá <strong>Migrar</strong> en la plantilla
          actual: comprueba que ninguna etiqueta se confunda entre las dos y
          guarda la nueva junto a la vieja; cuando no queden etiquetas viejas,
          quitá la vieja.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          {rows.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Sin plantillas: las etiquetas de balanza no se reconocen.
            </p>
          )}
          {rows.map(({ template, row, parsed, list, edited, problem }, index) => {
            // A layout in a migration is frozen: the old one reads the old
            // labels as printed, the new one was checked.
            const frozen = inMigration(template);
            const rowSaving =
              saveRow.isPending && saveRow.variables.row === template.template;
            const note =
              problem === undefined ? migrationNote(parsed) : undefined;
            return (
              <form
                key={template.template}
                className="flex flex-col gap-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!edited || problem !== undefined || saving) return;
                  saveRow.mutate(
                    { row: template.template, templates: list },
                    { onSuccess: () => undo(template) },
                  );
                }}
              >
                <div className={SCALE_ROW_GRID}>
                  <Field>
                    <FieldLabel htmlFor={`scale-template-${index}`}>
                      Plantilla
                    </FieldLabel>
                    <Input
                      id={`scale-template-${index}`}
                      className="font-mono"
                      maxLength={12}
                      autoComplete="off"
                      placeholder="200PPPIIII00"
                      value={row.template}
                      disabled={frozen || rowSaving}
                      onChange={(event) =>
                        update(template, { template: event.target.value })
                      }
                      aria-invalid={row.template !== "" && problem !== undefined}
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Decimales importe</FieldLabel>
                    <OptionSelect
                      items={amountDecimalsItems}
                      value={row.amountDecimals}
                      onChange={(value) =>
                        update(template, { amountDecimals: value })
                      }
                      ariaLabel={`Decimales del importe de la plantilla ${index + 1}`}
                      disabled={frozen || rowSaving}
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Decimales cantidad</FieldLabel>
                    <OptionSelect
                      items={quantityDecimalsItems}
                      value={row.quantityDecimals}
                      onChange={(value) =>
                        update(template, { quantityDecimals: value })
                      }
                      ariaLabel={`Decimales de la cantidad de la plantilla ${index + 1}`}
                      disabled={frozen || rowSaving}
                    />
                  </Field>
                  <div className="flex items-center gap-2">
                    {edited ? (
                      <>
                        <Button
                          type="submit"
                          aria-label={`Guardar plantilla ${index + 1}`}
                          disabled={problem !== undefined || saving}
                        >
                          {rowSaving ? "Guardando…" : "Guardar"}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          title="Deshacer"
                          aria-label={`Deshacer los cambios de la plantilla ${index + 1}`}
                          disabled={rowSaving}
                          onClick={() => undo(template)}
                        >
                          <Undo2 />
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          // Keeps its place when hidden so the rows line up.
                          className={frozen ? "invisible" : undefined}
                          aria-label={`Migrar plantilla ${index + 1}`}
                          disabled={saving}
                          onClick={() => setMigrating(template.template)}
                        >
                          Migrar
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`Quitar plantilla ${index + 1}`}
                          disabled={saving}
                          onClick={() => setRemoving(template.template)}
                        >
                          <Trash2 />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                {row.template !== "" && problem && (
                  <p className="text-sm text-destructive">{problem}</p>
                )}
                {edited &&
                  saveRow.isError &&
                  saveRow.variables.row === template.template && (
                    <p className="text-sm text-destructive">
                      {(saveRow.error as Error).message}
                    </p>
                  )}
                {edited && problem === undefined && (
                  <PricelessProductsWarning
                    templates={list}
                    priceless={priceless}
                    saved={saved}
                  />
                )}
                {note && (
                  <p className="text-sm text-muted-foreground">{note}</p>
                )}
              </form>
            );
          })}
          <form
            className="flex flex-col gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (addProblem !== undefined || saving) return;
              add.mutate([...saved, added], {
                onSuccess: () => setDraft(BLANK_TEMPLATE_ROW),
              });
            }}
          >
            <div className={SCALE_ROW_GRID}>
              <Field>
                <FieldLabel htmlFor="scale-template-new">
                  Nueva plantilla
                </FieldLabel>
                <Input
                  id="scale-template-new"
                  className="font-mono"
                  maxLength={12}
                  autoComplete="off"
                  placeholder="200PPPIIII00"
                  value={draft.template}
                  disabled={add.isPending}
                  onChange={(event) =>
                    setDraft({ ...draft, template: event.target.value })
                  }
                  aria-invalid={
                    draft.template !== "" && addProblem !== undefined
                  }
                />
              </Field>
              <Field>
                <FieldLabel>Decimales importe</FieldLabel>
                <OptionSelect
                  items={amountDecimalsItems}
                  value={draft.amountDecimals}
                  onChange={(value) =>
                    setDraft({ ...draft, amountDecimals: value })
                  }
                  ariaLabel="Decimales del importe de la nueva plantilla"
                  disabled={add.isPending}
                />
              </Field>
              <Field>
                <FieldLabel>Decimales cantidad</FieldLabel>
                <OptionSelect
                  items={quantityDecimalsItems}
                  value={draft.quantityDecimals}
                  onChange={(value) =>
                    setDraft({ ...draft, quantityDecimals: value })
                  }
                  ariaLabel="Decimales de la cantidad de la nueva plantilla"
                  disabled={add.isPending}
                />
              </Field>
              <div className="flex items-center">
                <Button
                  type="submit"
                  disabled={addProblem !== undefined || saving}
                >
                  {add.isPending ? "Agregando…" : "Agregar plantilla"}
                </Button>
              </div>
            </div>
            {draft.template !== "" && addProblem && (
              <p className="text-sm text-destructive">{addProblem}</p>
            )}
            {add.isError && (
              <p className="text-sm text-destructive">
                {(add.error as Error).message}
              </p>
            )}
            {addProblem === undefined && (
              <PricelessProductsWarning
                templates={[...saved, added]}
                priceless={priceless}
                saved={saved}
              />
            )}
          </form>
          {/* Under the new row, so they don't push it down as it is typed. */}
          {conflicts.map((conflict) => (
            <p
              key={conflict.code}
              className="text-sm text-amber-700 dark:text-amber-400"
            >
              Las plantillas {conflict.first.template.template} y{" "}
              {conflict.second.template.template} se confunden: la etiqueta{" "}
              {conflict.code} se lee como {describeScan(conflict.first)} con
              la primera y como {describeScan(conflict.second)} con la
              segunda. Gana la que está más arriba.
            </p>
          ))}
          <PricelessProductsWarning templates={saved} priceless={priceless} />
        </FieldGroup>
        {migratingFrom && (
          <ScaleMigrationDialog
            key={migratingFrom.template}
            from={migratingFrom}
            active={saved}
            priceless={priceless}
            onClose={() => setMigrating(undefined)}
          />
        )}
        {removingTemplate && (
          <ScaleRemovalDialog
            key={removingTemplate.template}
            template={removingTemplate}
            saved={saved}
            priceless={priceless}
            onClose={() => setRemoving(undefined)}
          />
        )}
      </CardContent>
    </Card>
  );
}

/** How many of the articles PricelessProductsWarning lists by name. */
const PRICELESS_SHOWN = 5;

/**
 * Warns about the articles without a price that `templates` leave with no
 * label bringing the amount (see isScaleAmountKey): no layout reads their
 * code any more, or one that only prints the weight reads it too. The
 * register can't charge them until they get a price, and the catalog only
 * takes one once these layouts are saved, so this warns instead of
 * blocking the save. With `saved`, `templates` is one unsaved change to
 * those layouts, and only the articles that change strands are named.
 */
function PricelessProductsWarning({
  templates,
  priceless,
  saved,
}: {
  templates: ScaleTemplate[];
  priceless: PricelessProduct[];
  saved?: ScaleTemplate[];
}) {
  const stranded = priceless.filter(
    (product) =>
      !isScaleAmountKey(product.barcode, templates) &&
      (saved === undefined || isScaleAmountKey(product.barcode, saved)),
  );
  if (stranded.length === 0) return null;
  const named = stranded
    .slice(0, PRICELESS_SHOWN)
    .map((product) => `${product.name} (${product.barcode})`)
    .join(", ");
  const rest = stranded.length - PRICELESS_SHOWN;
  return (
    <p className="text-sm text-amber-700 dark:text-amber-400">
      {saved ? "Con este cambio" : "Con estas plantillas"}
      {stranded.length === 1
        ? ", 1 artículo sin precio no se puede cobrar, porque ninguna etiqueta le trae el importe: "
        : `, ${stranded.length} artículos sin precio no se pueden cobrar, porque ninguna etiqueta les trae el importe: `}
      {named}
      {rest > 0 && ` y ${rest} más`}.{" "}
      {stranded.length === 1 ? "Cargale" : "Cargales"} el precio en el
      catálogo (por kilo, si la etiqueta trae el peso)
      {saved && "; el campo se habilita al guardar este cambio"}.
    </p>
  );
}

/**
 * Checks a new scale layout against the one it replaces and every other
 * saved one (see planScaleMigration in src/lib/barcodes.ts) as the user
 * types it, and saves it right away: next to the old one when both can
 * coexist, or in its place when the old labels have to be reprinted anyway.
 */
function ScaleMigrationDialog({
  from,
  active,
  priceless,
  onClose,
}: {
  from: ScaleTemplate;
  active: ScaleTemplate[];
  priceless: PricelessProduct[];
  onClose: () => void;
}) {
  const [row, setRow] = useState<TemplateRow>({
    template: from.template,
    amountDecimals: String(from.amountDecimals),
    quantityDecimals: String(from.quantityDecimals),
  });
  const migrate = useMutation({
    mutationFn: useConvexMutation(api.settings.migrateScaleTemplate),
  });
  const to = fromRow(row);
  const untouched = to.template === from.template;
  const plan = planScaleMigration(from, to, active);
  const inheritsPrefix =
    plan.kind !== "invalid" && catalogPrefixes(plan.template).length > 1;
  /** The layouts left active once migrated (their order aside). */
  const migrated =
    plan.kind === "compatible"
      ? [...active, plan.template]
      : plan.kind === "reprint"
        ? active.map((t) => (t.template === from.template ? plan.template : t))
        : undefined;

  function submit(replace: boolean) {
    migrate.mutate(
      { from: from.template, to, replace },
      { onSuccess: onClose },
    );
  }

  return (
    // Not dismissed while saving: the form behind would come back and could
    // save a list from before the migration lands.
    <Dialog
      open
      onOpenChange={(open) => !open && !migrate.isPending && onClose()}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Migrar la plantilla {from.template}</DialogTitle>
          <DialogDescription>
            Escribí la nueva configuración EAN-13 de la balanza. Si ninguna
            etiqueta puede confundirse entre las dos, la nueva se guarda junto
            a la actual y los artículos siguen con el mismo código en el
            catálogo ({catalogExamples(from)}). Cuando no queden etiquetas
            viejas en góndola, quitá la plantilla actual; hasta entonces
            ninguna de las dos se puede volver a migrar.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem_8rem]">
            <Field>
              <FieldLabel htmlFor="scale-migration-template">
                Nueva plantilla
              </FieldLabel>
              <Input
                id="scale-migration-template"
                className="font-mono"
                maxLength={12}
                autoComplete="off"
                autoFocus
                value={row.template}
                onChange={(event) =>
                  setRow({ ...row, template: event.target.value })
                }
                aria-invalid={!untouched && plan.kind === "invalid"}
              />
            </Field>
            <Field>
              <FieldLabel>Decimales importe</FieldLabel>
              <OptionSelect
                items={amountDecimalsItems}
                value={row.amountDecimals}
                onChange={(value) => setRow({ ...row, amountDecimals: value })}
                ariaLabel="Decimales del importe de la nueva plantilla"
              />
            </Field>
            <Field>
              <FieldLabel>Decimales cantidad</FieldLabel>
              <OptionSelect
                items={quantityDecimalsItems}
                value={row.quantityDecimals}
                onChange={(value) =>
                  setRow({ ...row, quantityDecimals: value })
                }
                ariaLabel="Decimales de la cantidad de la nueva plantilla"
              />
            </Field>
          </div>
          {untouched ? (
            <p className="text-sm text-muted-foreground">
              Cambiá la plantilla tal como la muestra la balanza.
            </p>
          ) : plan.kind === "compatible" ? (
            <p className="text-sm text-emerald-700 dark:text-emerald-400">
              Se puede migrar: ninguna etiqueta impresa con {from.template} se
              confunde con una de {to.template}, ni con las demás plantillas.
              {inheritsPrefix &&
                ` Los artículos cargados siguen con su código (${catalogExamples(from)}) y los nuevos también pueden ir con la cabecera ${templateHeader(to)} (${catalogExample(to)}).`}
            </p>
          ) : plan.kind === "reprint" ? (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              No se puede migrar sin reimprimir. {plan.problem}
            </p>
          ) : (
            <p className="text-sm text-destructive">{plan.problem}</p>
          )}
          {!untouched && migrated && (
            <PricelessProductsWarning
              templates={migrated}
              priceless={priceless}
              saved={active}
            />
          )}
          {migrate.isError && (
            <p className="text-sm text-destructive">
              {(migrate.error as Error).message}
            </p>
          )}
        </FieldGroup>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={migrate.isPending}
            onClick={onClose}
          >
            Cancelar
          </Button>
          {plan.kind === "reprint" ? (
            <Button
              type="button"
              variant="destructive"
              disabled={migrate.isPending}
              onClick={() => submit(true)}
            >
              {migrate.isPending
                ? "Guardando…"
                : "Reemplazar y reimprimir las etiquetas"}
            </Button>
          ) : (
            <Button
              type="button"
              disabled={
                untouched || plan.kind !== "compatible" || migrate.isPending
              }
              onClick={() => submit(false)}
            >
              {migrate.isPending ? "Guardando…" : "Migrar"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Confirms removing a saved layout, which saves at once: the labels printed
 * with it are no longer read, and removing the old layout of a migration
 * ends the migration.
 */
function ScaleRemovalDialog({
  template,
  saved,
  priceless,
  onClose,
}: {
  template: ScaleTemplate;
  saved: ScaleTemplate[];
  priceless: PricelessProduct[];
  onClose: () => void;
}) {
  const remove = useMutation({
    mutationFn: useConvexMutation(api.settings.saveScaleTemplates),
  });
  const rest = withoutTemplate(saved, template.template);
  const successor = successorOf(template, saved);

  return (
    // Not dismissed while saving, like ScaleMigrationDialog.
    <Dialog
      open
      onOpenChange={(open) => !open && !remove.isPending && onClose()}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Quitar la plantilla {template.template}</DialogTitle>
          <DialogDescription>
            {successor
              ? `Termina la migración a ${successor.template}: las etiquetas impresas con ${template.template} que queden en góndola ya no se reconocen al escanearlas.`
              : "Las etiquetas impresas con esta plantilla ya no se reconocen al escanearlas."}
          </DialogDescription>
        </DialogHeader>
        <PricelessProductsWarning
          templates={rest}
          priceless={priceless}
          saved={saved}
        />
        {remove.isError && (
          <p className="text-sm text-destructive">
            {(remove.error as Error).message}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={remove.isPending}
            onClick={onClose}
          >
            Cancelar
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={remove.isPending}
            onClick={() =>
              remove.mutate({ templates: rest }, { onSuccess: onClose })
            }
          >
            {remove.isPending ? "Quitando…" : "Quitar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Whether a scan that did not reach the ticket holds the register with a
 * dialog (see ScanErrorDialog) or is only said under the scan field. One
 * read under another dialog always holds it: that dialog covers the line.
 */
function ScanErrorDialogCard() {
  const { data: saved } = useQuery(
    convexQuery(api.settings.getScanErrorDialog, {}),
  );
  const save = useMutation({
    mutationFn: useConvexMutation(api.settings.saveScanErrorDialog),
  });
  if (saved === undefined) return null;
  // The box follows the click at once; the query catches up when it lands.
  const checked = save.isPending ? save.variables.enabled : saved;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Productos que no se agregan</CardTitle>
        <CardDescription>
          Cuando un código escaneado no está en el catálogo, o no se pudo
          buscar por falta de conexión, el producto no entra al ticket. Con el
          aviso, la caja se frena hasta que el cajero lo cierra con Esc o con
          el botón (el escáner no lo cierra), así no se embolsa sin cobrar
          por seguir escaneando sin mirar la pantalla. Sin el aviso, solo se
          ve el error en rojo debajo del campo de código. Lo que se escanea
          con la ayuda, el ítem manual, la búsqueda o los últimos tickets
          abiertos tampoco entra, y muestra el aviso siempre, porque esa
          ventana tapa el error en rojo.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={checked}
            disabled={save.isPending}
            onChange={(event) => save.mutate({ enabled: event.target.checked })}
          />
          Frenar la caja con un aviso
        </label>
        {save.isError && (
          <p className="text-sm text-destructive">
            {(save.error as Error).message}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function DepartmentsCard({ withIvaRate }: { withIvaRate: boolean }) {
  const { data: saved } = useQuery(
    convexQuery(api.settings.getDepartments, {}),
  );
  if (!saved) return null;
  return <DepartmentsForm saved={saved} withIvaRate={withIvaRate} />;
}

interface DepartmentRow {
  key: string;
  name: string;
  /** AlicIva Id as a string; the default rate when the row never set one. */
  ivaRateId: string;
}

const ivaRateItems = IVA_RATES.map((rate) => ({
  value: String(rate.id),
  label: rate.label,
}));

const BLANK_DEPARTMENT_ROW: DepartmentRow = {
  key: "",
  name: "",
  ivaRateId: String(DEFAULT_IVA_RATE_ID),
};

function toDepartmentRow(department: Department): DepartmentRow {
  return {
    key: department.key,
    name: department.name,
    ivaRateId: String(department.ivaRateId ?? DEFAULT_IVA_RATE_ID),
  };
}

function fromDepartmentRow(row: DepartmentRow): Department {
  const ivaRateId = Number(row.ivaRateId);
  return {
    key: normalizeDepartmentKey(row.key),
    name: row.name.trim(),
    // Only stored when it differs from the default, as the register reads it.
    ...(ivaRateId === DEFAULT_IVA_RATE_ID ? {} : { ivaRateId }),
  };
}

/**
 * Editor for the department keys (see src/lib/departments.ts): the letters
 * the cashier types before a price to add an item without a code. Like the
 * scale layouts (ScaleTemplatesForm), every action saves on its own and an
 * edit is kept under the saved key it edits until saved or undone.
 */
function DepartmentsForm({
  saved,
  withIvaRate,
}: {
  saved: Department[];
  /** Whether the IVA rate matters (a Responsable Inscripto's B/A tickets). */
  withIvaRate: boolean;
}) {
  /** Unsaved edits, by the saved key they edit (see withEdit). */
  const [edits, setEdits] = useState<Record<string, Partial<DepartmentRow>>>(
    {},
  );
  /** The key being typed to be added. */
  const [draft, setDraft] = useState<DepartmentRow>(BLANK_DEPARTMENT_ROW);
  const saveDepartments = useConvexMutation(api.settings.saveDepartments);
  const add = useMutation({
    mutationFn: (departments: Department[]) =>
      saveDepartments({ departments }),
  });
  /** Saves an edit or removal of the saved key `row`, named so it shows there. */
  const saveRow = useMutation({
    mutationFn: ({
      departments,
    }: {
      row: string;
      departments: Department[];
    }) => saveDepartments({ departments }),
  });
  // Each save sends the saved list with its own change, so a second one
  // sent before the first lands would undo the first.
  const saving = add.isPending || saveRow.isPending;
  const grid = withIvaRate
    ? "grid grid-cols-1 gap-4 sm:grid-cols-[6rem_1fr_8rem_8rem] sm:items-end"
    : "grid grid-cols-1 gap-4 sm:grid-cols-[6rem_1fr_8rem] sm:items-end";

  const rows = saved.map((department) => {
    const original = toDepartmentRow(department);
    const row = { ...original, ...edits[department.key] };
    const edited = JSON.stringify(row) !== JSON.stringify(original);
    const parsed = edited ? fromDepartmentRow(row) : department;
    const list = saved.map((d) => (d === department ? parsed : d));
    return {
      department,
      row,
      list,
      edited,
      // A repeated key shows on the row that repeats it.
      problem: edited
        ? (validateDepartment(parsed) ?? validateDepartments(list))
        : undefined,
    };
  });
  const added = fromDepartmentRow(draft);
  const addList = [...saved, added];
  const addProblem = validateDepartment(added) ?? validateDepartments(addList);
  const draftTouched = draft.key !== "" || draft.name !== "";

  function update(department: Department, patch: Partial<DepartmentRow>) {
    setEdits((current) =>
      withEdit(current, department.key, toDepartmentRow(department), patch),
    );
  }

  function undo(department: Department) {
    setEdits((current) => omitKey(current, department.key));
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Teclas de departamento</CardTitle>
        <CardDescription>
          Para cobrar un ítem que no está en el catálogo, como en una caja
          registradora clásica: en el campo de código se tipea la tecla, el
          precio y Enter (con la tecla <code>a</code> para
          &ldquo;Almacen&rdquo;, <code>a1500</code> agrega Almacen a $1500). La
          tecla tiene de 1 a {MAX_DEPARTMENT_KEY_LENGTH} letras; una tecla de
          más de una letra puede pisar un código interno que empiece igual y
          siga con números. La primera de la lista es la descripción con la
          que arranca el ítem manual (F2).
          {withIvaRate
            ? " La alícuota es la que lleva la línea en una Factura A o B."
            : ""}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          {rows.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Sin teclas: un ítem fuera del catálogo se carga solo con el
              ítem manual (F2).
            </p>
          )}
          {rows.map(({ department, row, list, edited, problem }, index) => {
            const touched = row.key !== "" || row.name !== "";
            const rowSaving =
              saveRow.isPending && saveRow.variables.row === department.key;
            return (
              <form
                key={department.key}
                className="flex flex-col gap-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!edited || problem !== undefined || saving) return;
                  saveRow.mutate(
                    { row: department.key, departments: list },
                    { onSuccess: () => undo(department) },
                  );
                }}
              >
                <div className={grid}>
                  <Field>
                    <FieldLabel htmlFor={`department-key-${index}`}>
                      Tecla
                    </FieldLabel>
                    <Input
                      id={`department-key-${index}`}
                      className="font-mono"
                      maxLength={MAX_DEPARTMENT_KEY_LENGTH}
                      autoComplete="off"
                      autoCapitalize="off"
                      placeholder="a"
                      value={row.key}
                      disabled={rowSaving}
                      onChange={(event) =>
                        update(department, { key: event.target.value })
                      }
                      aria-invalid={touched && problem !== undefined}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`department-name-${index}`}>
                      Descripción
                    </FieldLabel>
                    <Input
                      id={`department-name-${index}`}
                      maxLength={MAX_DEPARTMENT_NAME_LENGTH}
                      autoComplete="off"
                      placeholder="Almacen"
                      value={row.name}
                      disabled={rowSaving}
                      onChange={(event) =>
                        update(department, { name: event.target.value })
                      }
                    />
                  </Field>
                  {withIvaRate && (
                    <Field>
                      <FieldLabel>Alícuota IVA</FieldLabel>
                      <OptionSelect
                        items={ivaRateItems}
                        value={row.ivaRateId}
                        onChange={(value) =>
                          update(department, { ivaRateId: value })
                        }
                        ariaLabel={`Alícuota de IVA de la tecla ${index + 1}`}
                        disabled={rowSaving}
                      />
                    </Field>
                  )}
                  <div className="flex items-center gap-2">
                    {edited ? (
                      <>
                        <Button
                          type="submit"
                          aria-label={`Guardar tecla ${index + 1}`}
                          disabled={problem !== undefined || saving}
                        >
                          {rowSaving ? "Guardando…" : "Guardar"}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          title="Deshacer"
                          aria-label={`Deshacer los cambios de la tecla ${index + 1}`}
                          disabled={rowSaving}
                          onClick={() => undo(department)}
                        >
                          <Undo2 />
                        </Button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Quitar tecla ${index + 1}`}
                        disabled={saving}
                        onClick={() =>
                          saveRow.mutate({
                            row: department.key,
                            departments: saved.filter((d) => d !== department),
                          })
                        }
                      >
                        <Trash2 />
                      </Button>
                    )}
                  </div>
                </div>
                {touched && problem && (
                  <p className="text-sm text-destructive">{problem}</p>
                )}
                {saveRow.isError && saveRow.variables.row === department.key && (
                  <p className="text-sm text-destructive">
                    {(saveRow.error as Error).message}
                  </p>
                )}
              </form>
            );
          })}
          <form
            className="flex flex-col gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (addProblem !== undefined || saving) return;
              add.mutate(addList, {
                onSuccess: () => setDraft(BLANK_DEPARTMENT_ROW),
              });
            }}
          >
            <div className={grid}>
              <Field>
                <FieldLabel htmlFor="department-key-new">Nueva tecla</FieldLabel>
                <Input
                  id="department-key-new"
                  className="font-mono"
                  maxLength={MAX_DEPARTMENT_KEY_LENGTH}
                  autoComplete="off"
                  autoCapitalize="off"
                  placeholder="a"
                  value={draft.key}
                  disabled={add.isPending}
                  onChange={(event) =>
                    setDraft({ ...draft, key: event.target.value })
                  }
                  aria-invalid={draftTouched && addProblem !== undefined}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="department-name-new">
                  Descripción
                </FieldLabel>
                <Input
                  id="department-name-new"
                  maxLength={MAX_DEPARTMENT_NAME_LENGTH}
                  autoComplete="off"
                  placeholder="Almacen"
                  value={draft.name}
                  disabled={add.isPending}
                  onChange={(event) =>
                    setDraft({ ...draft, name: event.target.value })
                  }
                />
              </Field>
              {withIvaRate && (
                <Field>
                  <FieldLabel>Alícuota IVA</FieldLabel>
                  <OptionSelect
                    items={ivaRateItems}
                    value={draft.ivaRateId}
                    onChange={(value) =>
                      setDraft({ ...draft, ivaRateId: value })
                    }
                    ariaLabel="Alícuota de IVA de la nueva tecla"
                    disabled={add.isPending}
                  />
                </Field>
              )}
              <div className="flex items-center">
                <Button
                  type="submit"
                  disabled={addProblem !== undefined || saving}
                >
                  {add.isPending ? "Agregando…" : "Agregar tecla"}
                </Button>
              </div>
            </div>
            {draftTouched && addProblem && (
              <p className="text-sm text-destructive">{addProblem}</p>
            )}
            {add.isError && (
              <p className="text-sm text-destructive">
                {(add.error as Error).message}
              </p>
            )}
          </form>
        </FieldGroup>
      </CardContent>
    </Card>
  );
}
