import { QueryPending } from "@arca-sdk/reports/components/query-error";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { ArcaSettingsForm } from "@arca-sdk/settings/form";
import { loadSettings, useSettings } from "#/lib/queries";
import { checkService, lookupSettings, saveSettings } from "#/server/settings";

export const Route = createFileRoute("/_authed/settings")({
  // ARCA credentials are strictly the cashier's business.
  beforeLoad: ({ context }) => {
    if (context.role !== "cashier") throw redirect({ to: "/" });
  },
  loader: loadSettings,
  component: SettingsPage,
});

function SettingsPage() {
  const settingsQuery = useSettings();
  const settings = settingsQuery.data;

  if (!settings) {
    return (
      <QueryPending
        queries={[settingsQuery]}
        message="No se pudo cargar la configuración."
      />
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <ArcaSettingsForm
        key={settings.configured ? "configured" : "empty"}
        initial={settings}
        lookup={lookupSettings}
        save={saveSettings}
      />
      {settings.configured ? <ServiceCheck /> : null}
    </div>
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
