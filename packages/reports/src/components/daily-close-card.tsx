import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import type { PeriodSummary } from "@arca-sdk/core/analytics";
import { formatIsoDate } from "@arca-sdk/core/format";
import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import {
  buildDailyCloseTicket,
  type BusinessInfo,
  type PrintableDailyClose,
} from "@arca-sdk/print/lib/receipt";

/**
 * The cierre de caja of a single day, for the thermal printer, so the cash
 * can be counted against it. Nothing renders for a range of days, or for a
 * day without any movement; a day with only a return has no tickets but
 * still moved money, so it gets its close.
 */
export function DailyCloseCard({
  from,
  to,
  summary,
  business,
  description,
  extra,
}: {
  from: string;
  to: string;
  summary: PeriodSummary;
  business: BusinessInfo;
  description: string;
  /** What the app records besides the amounts: units, discounts, payment methods. */
  extra?: Pick<PrintableDailyClose, "units" | "discountCents" | "payments">;
}) {
  if (from !== to || (summary.tickets === 0 && summary.revenueCents === 0)) {
    return null;
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Cierre de caja</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <PrintTicketButton
          buildTicket={(width) =>
            buildDailyCloseTicket(
              {
                day: formatIsoDate(from),
                tickets: summary.tickets,
                revenueCents: summary.revenueCents,
                invoicedCents: summary.invoicedCents,
                salesCents: summary.salesCents,
                payments: [],
                ...extra,
              },
              business,
              width,
            )
          }
          showWidthToggle
        />
      </CardContent>
    </Card>
  );
}
