import { queryOptions } from "@tanstack/react-query";
import { getSettings } from "#/server/functions";
import { getTerminalSettings } from "#/server/mercadopago";

/** Public config view (no key material), shared by the header and routes. */
export const settingsQueryOptions = queryOptions({
  queryKey: ["settings"],
  queryFn: () => getSettings(),
});

/** Whether a Mercado Pago Point terminal is linked, and which one. */
export const terminalSettingsQueryOptions = queryOptions({
  queryKey: ["terminal-settings"],
  queryFn: () => getTerminalSettings(),
});
