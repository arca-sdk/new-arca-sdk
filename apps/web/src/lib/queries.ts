import { queryOptions } from "@tanstack/react-query";
import { getSettings } from "#/server/functions";

/** Public config view (no key material), shared by the header and routes. */
export const settingsQueryOptions = queryOptions({
  queryKey: ["settings"],
  queryFn: () => getSettings(),
});
