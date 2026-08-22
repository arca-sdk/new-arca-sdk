import { cn } from "../lib/utils.ts";

/** Inline keyboard-shortcut hint, e.g. next to a button label. */
function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex h-5 items-center rounded border border-current/20 bg-current/10 px-1.5 font-sans text-[10px] font-medium tracking-wide opacity-80",
        className,
      )}
      {...props}
    />
  );
}

export { Kbd };
