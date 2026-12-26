import { createServerOnlyFn } from "@tanstack/react-start";
import { api } from "../../convex/_generated/api";
import { requireSession } from "./auth";

/** Use a request-bound client. Never seed the browser's authenticated watches. */
export const previewSection = createServerOnlyFn(async (section?: string) => {
  const { convex } = await requireSession();
  return convex.query(api.tables.previewSection, { section });
});
