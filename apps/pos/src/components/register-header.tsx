import { CircleHelp } from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import { PosHeader } from "#/components/pos-header.tsx";

export function RegisterHeader({
  onHelp,
  helpLabel,
}: {
  /** Opens the cheat sheet; available while the register is open. */
  onHelp?: () => void;
  /** The help chord as shown to the cashier (e.g. "F1"). */
  helpLabel?: string;
}) {
  return (
    <PosHeader>
      {onHelp && (
        <Button
          variant="ghost"
          size="icon-lg"
          aria-label="Ayuda"
          title={helpLabel ? `Ayuda (${helpLabel})` : "Ayuda"}
          onClick={onHelp}
        >
          <CircleHelp />
        </Button>
      )}
    </PosHeader>
  );
}
