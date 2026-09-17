import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./card.tsx";

/** One figure with a caption above and a one-line detail below, for summary rows. */
export function StatCard({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <Card className="gap-1 py-4">
      <CardHeader className="px-4">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      <CardContent className="px-4 text-xs text-muted-foreground">
        {detail}
      </CardContent>
    </Card>
  );
}
