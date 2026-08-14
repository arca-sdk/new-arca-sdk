import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { environmentValidator } from "./schema";

const keyArgs = {
  environment: environmentValidator,
  service: v.string(),
  certificateFingerprint: v.string(),
};

/** Looks up a cached WSAA ticket by its composite key. */
export const getTicket = query({
  args: keyArgs,
  handler: async (ctx, args) => {
    return await ctx.db
      .query("wsaaTickets")
      .withIndex("by_key", (q) =>
        q
          .eq("environment", args.environment)
          .eq("service", args.service)
          .eq("certificateFingerprint", args.certificateFingerprint),
      )
      .first();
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
    const existing = await ctx.db
      .query("wsaaTickets")
      .withIndex("by_key", (q) =>
        q
          .eq("environment", args.environment)
          .eq("service", args.service)
          .eq("certificateFingerprint", args.certificateFingerprint),
      )
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        token: args.token,
        sign: args.sign,
        generationTime: args.generationTime,
        expirationTime: args.expirationTime,
      });
      return existing._id;
    }

    return await ctx.db.insert("wsaaTickets", args);
  },
});
