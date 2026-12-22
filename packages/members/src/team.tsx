import { useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import {
  OrganizationList,
  OrganizationProfile,
  useAuth,
} from "@clerk/tanstack-react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { Field, FieldLabel } from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import {
  addMemberByEmail,
  listPendingMembers,
  removePendingMember,
} from "./functions.ts";
import { teamHeaders } from "./team-auth.ts";
import { switchOptions } from "./organization-switcher.tsx";
import type { AddMemberResult } from "./members.ts";

const addedDate = new Intl.DateTimeFormat("es-AR", {
  day: "numeric",
  month: "long",
  timeZone: "America/Argentina/Buenos_Aires",
});

export function Team({
  orgId,
  pickerUrl,
}: {
  orgId: string;
  pickerUrl: string;
}) {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const queryKey = ["pending-members", orgId];
  const pending = useQuery({
    queryKey,
    enabled: typeof window !== "undefined" && auth.orgId === orgId,
    queryFn: async () =>
      listPendingMembers({ headers: await teamHeaders(orgId, auth) }),
  });
  const [email, setEmail] = useState("");
  // Refresh Clerk's list even if the membership write lost its response.
  const [profileKey, setProfileKey] = useState(0);
  const add = useMutation({
    mutationFn: async () =>
      addMemberByEmail({
        headers: await teamHeaders(orgId, auth),
        data: { email },
      }),
    onSuccess: (result) => {
      if (result.status === "added" || result.status === "pending")
        setEmail("");
    },
    onSettled: (result, error) => {
      if (
        error ||
        result?.status === "added" ||
        result?.status === "already_member"
      ) {
        setProfileKey((key) => key + 1);
      }
      return queryClient.invalidateQueries({ queryKey });
    },
  });
  const remove = useMutation({
    mutationFn: async (address: string) =>
      removePendingMember({
        headers: await teamHeaders(orgId, auth),
        data: { email: address },
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });

  return (
    <div className="flex flex-col gap-6">
      <Card className="mx-auto w-full max-w-3xl">
        <CardHeader>
          <CardTitle>Agregar al equipo</CardTitle>
          <CardDescription>
            Escribí el email de la cuenta de Google de la persona. Si ya inició
            sesión, se suma al equipo en el momento. Si todavía no entró, se
            suma automáticamente la primera vez que ingrese con esa cuenta.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-3">
            <form
              className="flex flex-col gap-3 sm:flex-row sm:items-end"
              onSubmit={(event) => {
                event.preventDefault();
                if (email.trim() && !add.isPending) add.mutate();
              }}
            >
              <Field>
                <FieldLabel htmlFor="member-email">Email de Google</FieldLabel>
                <Input
                  id="member-email"
                  type="email"
                  required
                  maxLength={254}
                  autoComplete="off"
                  placeholder="nombre@example.com"
                  value={email}
                  disabled={add.isPending}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    add.reset();
                  }}
                />
              </Field>
              <Button type="submit" disabled={add.isPending}>
                {add.isPending ? "Agregando…" : "Agregar"}
              </Button>
            </form>
            {add.isError && (
              <p role="alert" className="text-sm text-destructive">
                No se pudo confirmar el alta. Revisá los pendientes y la lista
                de miembros.
              </p>
            )}
            {add.data && <ResultMessage result={add.data} />}
            {pending.isError && (
              <p role="alert" className="text-sm text-destructive">
                No se pudo cargar la lista de pendientes. Recargá la página.
              </p>
            )}
            {pending.data?.length ? (
              <div className="border-t pt-4">
                <h2 className="text-sm font-medium">Pendientes</h2>
                <ul className="divide-y">
                  {pending.data.map((member) => (
                    <li
                      key={member.email}
                      className="flex items-center justify-between gap-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="wrap-anywhere text-sm">{member.email}</p>
                        <p className="text-xs text-muted-foreground">
                          Agregado el {addedDate.format(member.addedAt)}
                        </p>
                        {member.blocked && (
                          <p className="mt-1 text-xs text-muted-foreground">
                            Ingreso automático pausado. Revisá la lista de
                            miembros. Quitar el pendiente no cancela un alta en
                            curso ni elimina a un miembro. Si la persona sigue
                            sin acceso, quitá el pendiente y volvé a agregarla.
                          </p>
                        )}
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Quitar pendiente de ${member.email}`}
                        disabled={remove.isPending}
                        onClick={() => remove.mutate(member.email)}
                      >
                        Quitar
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {remove.isError && (
              <p role="alert" className="text-sm text-destructive">
                No se pudo quitar. Probá de nuevo.
              </p>
            )}
          </div>
        </CardContent>
      </Card>
      <div className="flex justify-center">
        <OrganizationProfile
          key={profileKey}
          path="/members"
          appearance={{
            elements: { membersPageInviteButton: { display: "none" } },
          }}
        >
          <OrganizationProfile.Page label="general" />
          <OrganizationProfile.Page label="members" />
          <OrganizationProfile.Page
            label="Cambiar de organización"
            labelIcon={<ArrowLeftRight size={16} />}
            url="switch-organization"
          >
            <OrganizationList {...switchOptions(pickerUrl)} />
          </OrganizationProfile.Page>
        </OrganizationProfile>
      </div>
    </div>
  );
}

function ResultMessage({ result }: { result: AddMemberResult }) {
  switch (result.status) {
    case "added":
    case "already_member":
      return (
        <p role="status" className="text-sm text-muted-foreground">
          {result.name} ya está en el equipo. Si está esperando para entrar, que
          toque «Ya me agregaron».
        </p>
      );
    case "pending":
      return (
        <p role="status" className="text-sm text-muted-foreground">
          {result.email} quedó pendiente. Se sumará al iniciar sesión.
        </p>
      );
    case "blocked":
      return (
        <p role="alert" className="text-sm text-destructive">
          Hay un alta sin confirmar para este email. Revisá la lista de
          pendientes.
        </p>
      );
    case "withdrawn":
      return (
        <p role="alert" className="text-sm text-destructive">
          La lista de pendientes cambió. Revisá el equipo antes de volver a
          agregar a la persona.
        </p>
      );
    case "limit_reached":
      return (
        <p role="alert" className="text-sm text-destructive">
          El equipo llegó al límite de integrantes. Liberá un lugar y probá de
          nuevo.
        </p>
      );
    case "invalid_email":
      return (
        <p role="alert" className="text-sm text-destructive">
          Revisá el email e ingresá una dirección válida.
        </p>
      );
  }
}
