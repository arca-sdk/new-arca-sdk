import { useEffect, useRef } from "react";
import {
  OrganizationList,
  SignOutButton,
  useOrganizationList,
  useUser,
} from "@clerk/tanstack-react-start";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { Button } from "@arca-sdk/ui/components/button";
import { checkMemberships } from "./functions.ts";

export function OrganizationPicker({
  kind,
}: {
  kind: "negocio" | "restaurante";
}) {
  const router = useRouter();
  const { user } = useUser();
  const email = user?.primaryEmailAddress?.emailAddress;
  const { isLoaded, setActive } = useOrganizationList();
  const started = useRef(false);
  const check = useMutation({
    mutationFn: async (retry: boolean) => {
      if (!setActive) throw new Error("Clerk no está disponible.");
      const { organizationId, count } = await checkMemberships();
      if (organizationId) {
        await setActive({ organization: organizationId });
        await router.navigate({ to: "/" });
      } else if (count > 1) {
        await user?.reload();
      }
      return { count, retry };
    },
  });

  // Only after sign-in, never as a side effect of a route preload.
  const { mutate } = check;
  useEffect(() => {
    if (!isLoaded || !user || started.current) return;
    started.current = true;
    mutate(false);
  }, [isLoaded, user, mutate]);

  if (
    check.isIdle ||
    (check.isPending && !check.variables) ||
    check.data?.count === 1
  ) {
    return (
      <p
        role="status"
        className="py-16 text-center text-sm text-muted-foreground"
      >
        Abriendo tu {kind}…
      </p>
    );
  }

  return (
    <div className="flex flex-col items-center gap-6 py-8">
      <div className="flex max-w-md flex-col items-center gap-3 text-center">
        <h1 className="text-lg font-semibold">Elegí tu {kind}</h1>
        {check.data?.count === 0 || check.isError || check.isPending ? (
          <>
            <p className="text-sm text-muted-foreground">
              Pedile a quien administra el {kind} que te agregue desde Equipo
              {email && (
                <>
                  {" "}
                  con el email <strong>{email}</strong>
                </>
              )}
              . Si es tu {kind}, podés crearlo acá.
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button disabled={check.isPending} onClick={() => mutate(true)}>
                {check.isPending ? "Revisando…" : "Ya me agregaron"}
              </Button>
              <SignOutButton>
                <Button variant="outline">Entrar con otra cuenta</Button>
              </SignOutButton>
            </div>
            {check.isError ? (
              <p role="alert" className="text-sm text-destructive">
                No se pudo abrir tu {kind}. Probá de nuevo o elegilo de la
                lista.
              </p>
            ) : check.data?.retry ? (
              <p role="status" className="text-sm text-muted-foreground">
                Todavía no estás en el equipo. Revisá el email y probá de nuevo.
              </p>
            ) : null}
          </>
        ) : null}
      </div>
      <OrganizationList
        key={check.data?.count}
        hidePersonal
        afterSelectOrganizationUrl="/"
        afterCreateOrganizationUrl="/"
      />
    </div>
  );
}
