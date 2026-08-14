import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { environmentValidator } from "./schema";

/** Returns the singleton ARCA configuration row, or null when unset. */
export const getConfig = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("arcaConfig").first();
  },
});

/**
 * Upserts the singleton configuration. Certificate / private key are optional
 * on update: when omitted the previously stored values are preserved, so the
 * UI never needs to echo the private key back.
 */
export const saveConfig = mutation({
  args: {
    cuit: v.number(),
    environment: environmentValidator,
    pointOfSale: v.number(),
    certificatePem: v.optional(v.string()),
    privateKeyPem: v.optional(v.string()),
    privateKeyPassphrase: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db.query("arcaConfig").first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        cuit: args.cuit,
        environment: args.environment,
        pointOfSale: args.pointOfSale,
        ...(args.certificatePem !== undefined
          ? { certificatePem: args.certificatePem }
          : {}),
        ...(args.privateKeyPem !== undefined
          ? { privateKeyPem: args.privateKeyPem }
          : {}),
        ...(args.privateKeyPassphrase !== undefined
          ? { privateKeyPassphrase: args.privateKeyPassphrase }
          : {}),
      });
      return existing._id;
    }

    if (!args.certificatePem || !args.privateKeyPem) {
      throw new Error(
        "certificatePem and privateKeyPem are required the first time the configuration is saved",
      );
    }

    return await ctx.db.insert("arcaConfig", {
      cuit: args.cuit,
      environment: args.environment,
      pointOfSale: args.pointOfSale,
      certificatePem: args.certificatePem,
      privateKeyPem: args.privateKeyPem,
      privateKeyPassphrase: args.privateKeyPassphrase,
    });
  },
});
