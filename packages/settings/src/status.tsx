import { Info, LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";

export function SetupStatus({
  title,
  children,
  waiting = true,
}: {
  title: string;
  children: ReactNode;
  waiting?: boolean;
}) {
  return (
    <div
      role="status"
      aria-atomic="true"
      className="flex items-start gap-3 rounded-lg border bg-muted/50 p-4 text-sm"
    >
      {waiting ? (
        <LoaderCircle aria-hidden="true" className="size-5 shrink-0 motion-safe:animate-spin" />
      ) : (
        <Info aria-hidden="true" className="size-5 shrink-0" />
      )}
      <div className="grid min-w-0 gap-1">
        <p className="font-medium">{title}</p>
        <p className="text-muted-foreground">{children}</p>
      </div>
    </div>
  );
}
