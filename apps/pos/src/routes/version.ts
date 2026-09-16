import { createFileRoute } from "@tanstack/react-router";
import { versionResponse } from "@arca-sdk/ui/lib/app-update";

/**
 * `GET /version`: which build the server is running, for the update banner
 * (`useAppUpdate` in `@arca-sdk/ui/lib/app-update`). Public and cheap, so
 * it sits outside `_authed`.
 */
export const Route = createFileRoute("/version")({
  server: { handlers: { GET: () => versionResponse() } },
});
