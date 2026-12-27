import { createFileRoute } from "@tanstack/react-router";
import { hostedArcaResponse } from "#/server/hosted-arca";

export const Route = createFileRoute("/api/arca/connect")({
  server: { handlers: { POST: ({ request }) => hostedArcaResponse(request) } },
});
