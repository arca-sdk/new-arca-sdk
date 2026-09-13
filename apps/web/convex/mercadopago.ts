import { v } from "convex/values";
import { requireUserId } from "./auth";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { encryptedValidator } from "./schema";

async function configForUser(ctx: QueryCtx, userId: string) {
  return await ctx.db
    .query("mercadoPagoConfig")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();
}

/** What the browser may know: whether a token is stored and which terminal. */
export const getSettings = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const config = await configForUser(ctx, userId);
    if (!config) return { configured: false as const };
    return {
      configured: true as const,
      terminalId: config.terminalId,
      printOnTerminal: config.printOnTerminal ?? false,
    };
  },
});

/**
 * The caller's row, token included — as ciphertext, so only the Start server
 * (which holds CONFIG_ENCRYPTION_KEY) can use it.
 */
export const getCredentials = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    return await configForUser(ctx, userId);
  },
});

/**
 * Upserts the caller's Mercado Pago configuration. `terminalId` and
 * `printOnTerminal` are the whole desired state (the settings form always
 * sends both, and an omitted terminal unpairs it). Only the token is
 * optional on update: omitted, the stored one is kept, so the UI never
 * echoes it back.
 */
export const saveConfig = mutation({
  args: {
    accessToken: v.optional(encryptedValidator),
    terminalId: v.optional(v.string()),
    printOnTerminal: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const existing = await configForUser(ctx, userId);
    if (existing) {
      await ctx.db.patch(existing._id, {
        terminalId: args.terminalId,
        printOnTerminal: args.printOnTerminal,
        ...(args.accessToken !== undefined
          ? { accessToken: args.accessToken }
          : {}),
      });
      return existing._id;
    }
    if (!args.accessToken) {
      throw new Error(
        "accessToken is required the first time the configuration is saved",
      );
    }
    return await ctx.db.insert("mercadoPagoConfig", {
      userId,
      accessToken: args.accessToken,
      terminalId: args.terminalId,
      printOnTerminal: args.printOnTerminal,
    });
  },
});

/** Forgets the token and terminal; past charges and invoices stay. */
export const removeConfig = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const existing = await configForUser(ctx, userId);
    if (existing) await ctx.db.delete(existing._id);
  },
});
