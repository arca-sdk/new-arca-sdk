import { v } from "convex/values";
import { requireOrgId } from "./auth";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { encryptedValidator } from "./schema";

async function configForOrg(ctx: QueryCtx, orgId: string) {
  return await ctx.db
    .query("mercadoPagoConfig")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .unique();
}

/** What the browser may know: whether a token is stored and which terminal. */
export const getSettings = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    const config = await configForOrg(ctx, orgId);
    if (!config) return { configured: false as const };
    return {
      configured: true as const,
      terminalId: config.terminalId,
      printOnTerminal: config.printOnTerminal ?? false,
    };
  },
});

/**
 * The business's row, token included — as ciphertext, so only the Start
 * server (which holds CONFIG_ENCRYPTION_KEY) can use it.
 */
export const getCredentials = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    return await configForOrg(ctx, orgId);
  },
});

/**
 * Upserts the business's Mercado Pago configuration. `terminalId` and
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
    const orgId = await requireOrgId(ctx);
    const existing = await configForOrg(ctx, orgId);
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
      orgId,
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
    const orgId = await requireOrgId(ctx);
    const existing = await configForOrg(ctx, orgId);
    if (existing) await ctx.db.delete(existing._id);
  },
});
