import { v } from "convex/values";
import { requireUserId } from "./auth";
import { mutation, query } from "./_generated/server";
import { environmentValidator } from "./schema";
import type { QueryCtx } from "./_generated/server";

const keyArgs = {
  environment: environmentValidator,
  service: v.string(),
  certificateFingerprint: v.string(),
};

/**
 * Tickets are scoped by user on top of the WSAA cache key: two accounts that
 * happen to upload the same certificate still get independent cache entries.
 */
async function ticketForKey(
  ctx: QueryCtx,
  userId: string,
  key: {
    environment: "production" | "homologacion";
    service: string;
    certificateFingerprint: string;
  },
) {
  return await ctx.db
    .query("wsaaTickets")
    .withIndex("by_key", (q) =>
      q
        .eq("userId", userId)
        .eq("environment", key.environment)
        .eq("service", key.service)
        .eq("certificateFingerprint", key.certificateFingerprint),
    )
    .first();
}

/** Looks up a cached WSAA ticket by its composite key. */
export const getTicket = query({
  args: keyArgs,
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    return await ticketForKey(ctx, userId, args);
  },
});

/** Upserts a WSAA ticket for its composite key. */
export const saveTicket = mutation({
  args: {
    ...keyArgs,
    token: v.string(),
    sign: v.string(),
    generationTime: v.string(),
    expirationTime: v.string(),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const existing = await ticketForKey(ctx, userId, args);

    if (existing) {
      await ctx.db.patch(existing._id, {
        token: args.token,
        sign: args.sign,
        generationTime: args.generationTime,
        expirationTime: args.expirationTime,
      });
      return existing._id;
    }

    return await ctx.db.insert("wsaaTickets", { userId, ...args });
  },
});
