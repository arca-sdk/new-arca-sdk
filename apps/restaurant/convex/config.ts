import { v } from "convex/values";
import { requireCashier } from "./auth";
import { mutation, query } from "./_generated/server";
import {
  encryptedValidator,
  environmentValidator,
  issuerIvaConditionValidator,
} from "./schema";
import type { QueryCtx } from "./_generated/server";

/** The restaurant's ARCA configuration row, if any. */
export async function configForOrg(ctx: QueryCtx, orgId: string) {
  return await ctx.db
    .query("arcaConfig")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .unique();
}

/**
 * Public view of the restaurant's configuration: no key material, only whether
 * it is present. This is what the browser is allowed to see. Cashier-only —
 * waiters never deal with ARCA.
 */
export const getSettings = query({
  args: {},
  handler: async (ctx) => {
    const { orgId } = await requireCashier(ctx);
    const config = await configForOrg(ctx, orgId);
    if (!config) return { configured: false as const };

    return {
      configured: true as const,
      cuit: config.cuit,
      environment: config.environment,
      pointOfSale: config.pointOfSale,
      issuerIvaCondition: config.issuerIvaCondition ?? ("monotributo" as const),
      facturaALeyenda: config.facturaALeyenda ?? false,
      hasCertificate: config.certificatePem.ciphertext.length > 0,
      hasPrivateKey: config.privateKeyPem.ciphertext.length > 0,
    };
  },
});

/**
 * The restaurant's full configuration, key material included — but the PEMs
 * are ciphertext, so only the TanStack Start server (which holds
 * CONFIG_ENCRYPTION_KEY) can make anything of them.
 */
export const getCredentials = query({
  args: {},
  handler: async (ctx) => {
    const { orgId } = await requireCashier(ctx);
    return await configForOrg(ctx, orgId);
  },
});

/**
 * Upserts the restaurant's configuration. Certificate / private key are
 * optional on update: when omitted the previously stored values are preserved,
 * so the UI never needs to echo the private key back.
 */
export const saveConfig = mutation({
  args: {
    cuit: v.number(),
    environment: environmentValidator,
    pointOfSale: v.number(),
    issuerIvaCondition: issuerIvaConditionValidator,
    facturaALeyenda: v.optional(v.boolean()),
    certificatePem: v.optional(encryptedValidator),
    privateKeyPem: v.optional(encryptedValidator),
    privateKeyPassphrase: v.optional(encryptedValidator),
  },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    const existing = await configForOrg(ctx, orgId);

    if (existing) {
      await ctx.db.patch(existing._id, {
        cuit: args.cuit,
        environment: args.environment,
        pointOfSale: args.pointOfSale,
        issuerIvaCondition: args.issuerIvaCondition,
        facturaALeyenda: args.facturaALeyenda,
        ...(args.certificatePem !== undefined
          ? { certificatePem: args.certificatePem }
          : {}),
        ...(args.privateKeyPem !== undefined
          ? { privateKeyPem: args.privateKeyPem }
          : {}),
        // Replacing a protected key with an unencrypted one clears its old passphrase.
        ...(args.privateKeyPem !== undefined || args.privateKeyPassphrase !== undefined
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
      orgId,
      cuit: args.cuit,
      environment: args.environment,
      pointOfSale: args.pointOfSale,
      issuerIvaCondition: args.issuerIvaCondition,
      facturaALeyenda: args.facturaALeyenda,
      certificatePem: args.certificatePem,
      privateKeyPem: args.privateKeyPem,
      privateKeyPassphrase: args.privateKeyPassphrase,
    });
  },
});
