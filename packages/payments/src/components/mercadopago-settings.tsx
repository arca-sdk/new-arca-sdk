import { useState } from "react";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import {
  SANDBOX_TERMINAL_ID,
  type PointTerminal,
  type TerminalOperatingMode,
} from "../lib/mercadopago-point";
import { useAsync } from "../lib/use-async";

/** What the browser may know about the saved Mercado Pago configuration. */
export type MercadoPagoSettingsView =
  | { configured: false }
  | { configured: true; terminalId?: string; printOnTerminal: boolean };

export interface MercadoPagoSettingsInput {
  /** Omitted on update to keep the stored token. */
  accessToken?: string;
  terminalId?: string;
  printOnTerminal: boolean;
}

export interface MercadoPagoSettingsProps {
  settings: MercadoPagoSettingsView | undefined;
  /** Where Mercado Pago must send the `orders` topic; undefined when unknown. */
  webhookUrl?: string;
  onSave: (input: MercadoPagoSettingsInput) => Promise<unknown>;
  /** Lists the terminals of the typed token, or of the saved one when omitted. */
  onListTerminals: (input: { accessToken?: string }) => Promise<PointTerminal[]>;
  onSetOperatingMode: (input: {
    terminalId: string;
    mode: "PDV" | "STANDALONE";
    accessToken?: string;
  }) => Promise<PointTerminal[]>;
  onRemove: () => Promise<unknown>;
}

const MODE_LABELS: Record<TerminalOperatingMode, string> = {
  PDV: "PDV (integrado)",
  STANDALONE: "STANDALONE (manual)",
  UNDEFINED: "sin configurar",
};

/**
 * The "Mercado Pago Point" card of the settings page: production access
 * token (write-only), the terminal the register drives, its operating mode,
 * and the webhook URL to paste in Mercado Pago's dashboard.
 */
export function MercadoPagoSettings({
  settings,
  webhookUrl,
  onSave,
  onListTerminals,
  onSetOperatingMode,
  onRemove,
}: MercadoPagoSettingsProps) {
  const configured = settings?.configured === true;
  const [accessToken, setAccessToken] = useState("");
  const [terminalId, setTerminalId] = useState(
    settings?.configured ? (settings.terminalId ?? "") : "",
  );
  const [printOnTerminal, setPrintOnTerminal] = useState(
    settings?.configured ? settings.printOnTerminal : false,
  );
  const [terminals, setTerminals] = useState<PointTerminal[] | undefined>();

  const tokenArg = accessToken.trim() || undefined;
  const canTalk = configured || tokenArg !== undefined;

  const list = useAsync(async () => {
    const found = await onListTerminals({ accessToken: tokenArg });
    setTerminals(found);
    return found;
  });
  const setMode = useAsync(async (mode: "PDV" | "STANDALONE") => {
    const updated = await onSetOperatingMode({
      terminalId: terminalId.trim(),
      mode,
      accessToken: tokenArg,
    });
    setTerminals((current) =>
      current?.map((terminal) => {
        const change = updated.find((entry) => entry.id === terminal.id);
        return change ? { ...terminal, operating_mode: change.operating_mode } : terminal;
      }),
    );
    return updated;
  });
  const save = useAsync(async () => {
    await onSave({
      accessToken: tokenArg,
      terminalId: terminalId.trim() || undefined,
      printOnTerminal,
    });
    setAccessToken("");
    // useAsync shows the "saved" hint off `data`, so a bare `undefined` won't do.
    return true;
  });
  const remove = useAsync(async () => {
    if (!window.confirm("¿Desvincular Mercado Pago Point de esta cuenta?")) {
      return;
    }
    await onRemove();
    setTerminalId("");
    setTerminals(undefined);
    save.reset();
  });

  // The "saved" hint describes the form as it was saved: an edit of any
  // field (token, terminal, printing) takes it down until the next save.
  const saveReset = save.reset;
  function editAccessToken(value: string) {
    setAccessToken(value);
    saveReset();
  }
  function editTerminalId(value: string) {
    setTerminalId(value);
    saveReset();
  }
  function editPrintOnTerminal(value: boolean) {
    setPrintOnTerminal(value);
    saveReset();
  }

  const selected = terminals?.find((terminal) => terminal.id === terminalId.trim());
  const busy = list.pending || setMode.pending || save.pending || remove.pending;
  const canSave =
    !busy && (configured || tokenArg !== undefined);

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    void save.run();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Mercado Pago Point</CardTitle>
        <CardDescription>
          Con una terminal Point Smart vinculada, la caja manda el importe al
          dispositivo y, cuando el pago se acredita, emite la factura sola.
          {configured ? " Configurado." : ""}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="mp-access-token">
                Token de acceso{configured ? " — configurado" : ""}
              </FieldLabel>
              <Input
                id="mp-access-token"
                type="password"
                autoComplete="off"
                placeholder={
                  configured
                    ? "Dejar vacío para conservar el token guardado"
                    : "APP_USR-…"
                }
                value={accessToken}
                onChange={(event) => editAccessToken(event.target.value)}
              />
              <FieldDescription>
                Credencial de producción de tu aplicación en Mercado Pago
                Developers (Tus integraciones › Credenciales de producción).
                Solo escritura: se guarda cifrado y nunca se vuelve a mostrar.
                Para probar sin hardware, usá el token de prueba y la terminal
                virtual {SANDBOX_TERMINAL_ID}.
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="mp-terminal-id">Terminal</FieldLabel>
              <div className="flex flex-wrap gap-2">
                <Input
                  id="mp-terminal-id"
                  className="min-w-64 flex-1 font-mono text-xs"
                  placeholder="NEWLAND_N950__N950NCB…"
                  spellCheck={false}
                  value={terminalId}
                  onChange={(event) => editTerminalId(event.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={!canTalk || busy}
                  onClick={() => void list.run()}
                >
                  {list.pending ? "Buscando…" : "Buscar terminales"}
                </Button>
              </div>
              {list.error && (
                <p className="text-sm text-destructive">{list.error}</p>
              )}
              {terminals && terminals.length === 0 && (
                <FieldDescription>
                  La cuenta no tiene terminales vinculadas. Vinculá la Point
                  desde la app de Mercado Pago (una caja por terminal) y volvé
                  a buscar.
                </FieldDescription>
              )}
              {terminals && terminals.length > 0 && (
                <ul className="flex flex-col gap-1">
                  {terminals.map((terminal) => (
                    <li key={terminal.id}>
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <input
                          type="radio"
                          name="mp-terminal"
                          checked={terminalId.trim() === terminal.id}
                          onChange={() => editTerminalId(terminal.id)}
                        />
                        <span className="font-mono text-xs">{terminal.id}</span>
                        {terminal.external_pos_id && (
                          <span className="text-muted-foreground">
                            {terminal.external_pos_id}
                          </span>
                        )}
                        <Badge variant="secondary">
                          {MODE_LABELS[terminal.operating_mode] ??
                            terminal.operating_mode}
                        </Badge>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              {selected && (
                <div className="flex flex-wrap items-center gap-2">
                  {selected.operating_mode === "PDV" ? (
                    <>
                      <FieldDescription>
                        Modo PDV activo: la terminal solo cobra lo que manda la
                        caja.
                      </FieldDescription>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => void setMode.run("STANDALONE")}
                      >
                        Volver a modo manual
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => void setMode.run("PDV")}
                      >
                        {setMode.pending ? "Cambiando…" : "Activar modo PDV"}
                      </Button>
                      <FieldDescription>
                        Necesario para recibir cobros desde la caja; después
                        reiniciá la terminal. En PDV ya no se puede tipear el
                        importe en el dispositivo.
                      </FieldDescription>
                    </>
                  )}
                </div>
              )}
              {setMode.error && (
                <p className="text-sm text-destructive">{setMode.error}</p>
              )}
            </Field>

            <Field>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={printOnTerminal}
                  onChange={(event) => editPrintOnTerminal(event.target.checked)}
                />
                Imprimir también el comprobante de pago en la terminal
              </label>
              <FieldDescription>
                Desmarcado, la terminal no imprime nada y el ticket sale solo
                por la impresora de la caja.
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel>Notificaciones (webhook)</FieldLabel>
              <FieldDescription>
                En Mercado Pago Developers › Tus integraciones › Webhooks,
                registrá esta URL para el tema «Order (Mercado Pago)» y guardá
                la clave secreta en Convex con{" "}
                <code>npx convex env set MERCADOPAGO_WEBHOOK_SECRET …</code>.
                Sin webhook la caja igual funciona: consulta el estado cada
                pocos segundos.
              </FieldDescription>
              {webhookUrl ? (
                <code className="block rounded-md bg-muted px-2 py-1 text-xs break-all select-all">
                  {webhookUrl}
                </code>
              ) : (
                <FieldDescription>
                  Definí VITE_CONVEX_SITE_URL para ver la URL del webhook.
                </FieldDescription>
              )}
            </Field>

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={!canSave}>
                {save.pending ? "Guardando…" : "Guardar"}
              </Button>
              {configured && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void remove.run()}
                >
                  Desvincular
                </Button>
              )}
              {save.data !== undefined && !save.pending && !save.error && (
                <span className="text-sm text-emerald-600 dark:text-emerald-400">
                  Configuración guardada.
                </span>
              )}
              {save.error && (
                <span className="text-sm text-destructive">{save.error}</span>
              )}
              {remove.error && (
                <span className="text-sm text-destructive">{remove.error}</span>
              )}
            </div>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}
