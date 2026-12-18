import { Link } from "@tanstack/react-router";
import { CreditCard } from "lucide-react";
import { formatIsoDate, toIsoDate } from "@arca-sdk/core/format";
import { cn } from "@arca-sdk/ui/lib/utils";
import { daysUntil, useSubscription } from "#/lib/use-subscription.ts";

/** From how many days before the end a trial or a paid-up cancellation warns. */
const WARN_DAYS = 5;

/**
 * Warns while there is still time to act: a trial or a cancelled
 * subscription about to run out, and a failed charge from the first day,
 * because that one the owner does not know about. Silent the rest of the
 * time, and for a blocked business, which sees the billing page instead.
 */
export function SubscriptionBanner({ className }: { className?: string }) {
  const { data, access, now } = useSubscription();
  if (!access?.allowed || now === undefined) return null;

  let message: string;
  if (access.reason === "trial" && data?.state?.status === "past_due") {
    message = `No pudimos cobrar la suscripción. Tu prueba gratis sigue vigente hasta el ${formatIsoDate(toIsoDate(access.until))}.`;
  } else if (access.reason === "grace") {
    message = `Todavía no se confirmó la renovación. La caja sigue funcionando hasta el ${formatIsoDate(toIsoDate(access.until))}.`;
  } else if (
    (access.reason === "trial" || access.reason === "cancelled_paid") &&
    daysUntil(access.until, now) <= WARN_DAYS
  ) {
    const days = daysUntil(access.until, now);
    const left = days === 1 ? "Queda 1 día" : `Quedan ${days} días`;
    message =
      access.reason === "trial"
        ? `${left} de prueba gratis.`
        : `${left} de la suscripción cancelada.`;
  } else {
    return null;
  }

  return (
    <div
      role="status"
      className={cn(
        "flex items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300",
        className,
      )}
    >
      <CreditCard className="size-5 shrink-0" aria-hidden />
      <p>
        {message}{" "}
        <Link to="/billing" className="font-medium underline underline-offset-2">
          Ver suscripción
        </Link>
      </p>
    </div>
  );
}
