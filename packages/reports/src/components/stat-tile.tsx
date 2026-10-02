import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";

/**
 * One totals tile: a label, the amount and a line of detail, plus on a
 * report the change against the previous period (see changeLabel).
 */
export function StatTile({
  label,
  value,
  detail,
  change,
}: {
  label: string;
  value: string;
  detail: string;
  change?: string;
}) {
  return (
    <Card className="gap-1 py-4">
      <CardHeader className="px-4">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-0.5 px-4 text-xs text-muted-foreground">
        <span>{detail}</span>
        {change !== undefined && <span className="tabular-nums">{change}</span>}
      </CardContent>
    </Card>
  );
}
