import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import { buildSaleTicket } from "@arca-sdk/print/lib/receipt";
import { INVOICE_HOTKEYS, useHotkey } from "@arca-sdk/ui/lib/hotkeys";

export const jobs: number[][] = [];
const lan = { host: "192.168.0.1" };
localStorage.setItem("thermal-printer", JSON.stringify({ transport: "lan", lan }));
Object.assign(window, {
  arcaDesktop: {
    async printTcp({ data }: { data: Uint8Array }) {
      jobs.push([...data]);
      if (jobs.length === 1) throw new Error("Sin impresora");
    },
  },
});

function Register({ amount }: { amount: number }) {
  useHotkey(INVOICE_HOTKEYS.createAndPrint, () => {
    document.title = "charged";
  });
  return (
    <PrintTicketButton
      buildTicket={(width) => buildSaleTicket({ createdAt: 0, amount }, {}, width)}
    />
  );
}

const root = createRoot(document.body);
export function render(amount: number) {
  flushSync(() => root.render(<Register amount={amount} />));
}
