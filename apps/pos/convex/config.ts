import { v } from "convex/values";
import { requireAdminOrgId, requireOrg, requireOrgId } from "./auth";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./_generated/server";
import { encryptedValidator, environmentValidator, issuerIvaConditionValidator } from "./schema";
import type { MutationCtx, QueryCtx } from "./_generated/server";

/** The caller's ARCA configuration row, if any. */
export async function configForOrg(ctx: QueryCtx, orgId: string) {
  return await ctx.db
    .query("arcaConfig")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .unique();
}

/**
 * Public view of the caller's configuration: no key material, only whether it
 * is present. This is what the browser is allowed to see.
 */
export const getSettings = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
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
      businessName: config.businessName,
      businessAddress: config.businessAddress,
      grossIncome: config.grossIncome,
      activityStart: config.activityStart,
    };
  },
});

/**
 * The caller's full configuration, key material included — but the PEMs are
 * ciphertext, so only the TanStack Start server (which holds
 * CONFIG_ENCRYPTION_KEY) can make anything of them.
 */
export const getCredentials = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    return await configForOrg(ctx, orgId);
  },
});

/**
 * Upserts the caller's configuration. Certificate / private key are optional
 * on update: when omitted the previously stored values are preserved, so the
 * UI never needs to echo the private key back.
 */
export const saveConfig = mutation({
  args: {
    cuit: v.number(),
    environment: environmentValidator,
    pointOfSale: v.number(),
    issuerIvaCondition: issuerIvaConditionValidator,
    facturaALeyenda: v.optional(v.boolean()),
    businessName: v.optional(v.string()),
    businessAddress: v.optional(v.string()),
    grossIncome: v.optional(v.string()),
    activityStart: v.optional(v.string()),
    certificatePem: v.optional(encryptedValidator),
    privateKeyPem: v.optional(encryptedValidator),
    privateKeyPassphrase: v.optional(encryptedValidator),
    enrollmentAlias: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const orgId = await requireAdminOrgId(ctx);
    if (args.enrollmentAlias && args.certificatePem && args.privateKeyPem) {
      await clearDraft(ctx, args.environment, args.enrollmentAlias);
    }
    const existing = await configForOrg(ctx, orgId);

    if (existing) {
      await ctx.db.patch(existing._id, {
        cuit: args.cuit,
        environment: args.environment,
        pointOfSale: args.pointOfSale,
        issuerIvaCondition: args.issuerIvaCondition,
        facturaALeyenda: args.facturaALeyenda,
        // Header fields are set as sent: omitting one clears it (same as web).
        businessName: args.businessName,
        businessAddress: args.businessAddress,
        grossIncome: args.grossIncome,
        activityStart: args.activityStart,
        ...(args.certificatePem !== undefined ? { certificatePem: args.certificatePem } : {}),
        ...(args.privateKeyPem !== undefined ? { privateKeyPem: args.privateKeyPem } : {}),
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
      businessName: args.businessName,
      businessAddress: args.businessAddress,
      grossIncome: args.grossIncome,
      activityStart: args.activityStart,
      certificatePem: args.certificatePem,
      privateKeyPem: args.privateKeyPem,
      privateKeyPassphrase: args.privateKeyPassphrase,
    });
  },
});

type Environment = "production" | "homologacion";

async function enrollment(ctx: QueryCtx, environment: Environment) {
  const { orgId, userId, role } = await requireOrg(ctx);
  if (role !== "admin") throw new Error("Solo un administrador puede configurar ARCA.");
  const row = await ctx.db
    .query("arcaEnrollments")
    .withIndex("by_org_environment", (q) => q.eq("orgId", orgId).eq("environment", environment))
    .unique();
  return { orgId, userId, row };
}

const windowMs = 15 * 60_000;
const retentionMs = 24 * 60 * 60_000;

export const expireEnrollment = internalMutation({
  args: { id: v.union(v.id("arcaEnrollments"), v.id("arcaEnrollmentLimits")) },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (row && row.expiresAt <= Date.now()) await ctx.db.delete(id);
  },
});

/** Serialized across concurrent Vercel invocations. A lease can expire, but
 * a checkpoint must be explicitly recovered or discarded before reissuing. */
export const reserveEnrollment = mutation({
  args: { environment: environmentValidator, lease: v.string(), subject: v.string() },
  handler: async (ctx, { environment, lease, subject }) => {
    const { row, orgId, userId } = await enrollment(ctx, environment);
    const now = Date.now();
    if (!/^[a-f0-9]{64}$/.test(subject) || lease.length !== 36)
      throw new Error("Invalid reservation");
    if (row && row.busyUntil > now) return "busy" as const;
    if (row?.draft && row.expiresAt > now) {
      return row.userId === userId ? ("recover" as const) : ("busy" as const);
    }
    // Bound a single login, administrator and organization independently.
    for (const key of ["org/" + orgId, "user/" + userId, "subject/" + subject]) {
      const counter = await ctx.db
        .query("arcaEnrollmentLimits")
        .withIndex("by_key", (q) => q.eq("key", key))
        .unique();
      if (counter && counter.expiresAt > now) {
        if (counter.attempts >= 4) return "limited" as const;
        await ctx.db.patch(counter._id, { attempts: counter.attempts + 1 });
      } else {
        if (counter) await ctx.db.delete(counter._id);
        const id = await ctx.db.insert("arcaEnrollmentLimits", {
          key,
          attempts: 1,
          expiresAt: now + windowMs,
        });
        await ctx.scheduler.runAfter(windowMs, internal.config.expireEnrollment, { id });
      }
    }
    if (row) await ctx.db.delete(row._id);
    const id = await ctx.db.insert("arcaEnrollments", {
      orgId,
      userId,
      environment,
      lease,
      busyUntil: now + 240_000,
      expiresAt: now + retentionMs,
    });
    await ctx.scheduler.runAfter(retentionMs, internal.config.expireEnrollment, { id });
    return "reserved" as const;
  },
});

export const checkpointEnrollment = mutation({
  args: {
    environment: environmentValidator,
    lease: v.string(),
    finish: v.boolean(),
    checkpoint: v.optional(v.object({ alias: v.string(), draft: encryptedValidator })),
  },
  handler: async (ctx, { environment, lease, checkpoint, finish }) => {
    const { row, userId } = await enrollment(ctx, environment);
    if (!row || row.userId !== userId || row.lease !== lease || row.busyUntil <= Date.now()) {
      throw new Error("La sesión de conexión venció.");
    }
    if (
      checkpoint &&
      (!/^arca[a-f0-9]{12}$/.test(checkpoint.alias) ||
        (row.alias && row.alias !== checkpoint.alias) ||
        checkpoint.draft.ciphertext.length > 65536)
    ) {
      throw new Error("Solicitud inválida.");
    }
    if (finish && !row.draft && !checkpoint) return ctx.db.delete(row._id);
    await ctx.db.patch(row._id, { ...checkpoint, ...(finish ? { busyUntil: 0 } : {}) });
  },
});

export const pendingEnrollment = query({
  args: { environment: environmentValidator },
  handler: async (ctx, { environment }) => {
    const { row, userId } = await enrollment(ctx, environment);
    if (!row || row.userId !== userId || row.expiresAt <= Date.now()) return null;
    if (row.busyUntil > Date.now()) return { busy: true as const };
    if (!row.alias || !row.draft) return null;
    return { busy: false as const, draft: row.draft, alias: row.alias, lease: row.lease };
  },
});

async function clearDraft(ctx: MutationCtx, environment: Environment, alias: string) {
  const { row, userId } = await enrollment(ctx, environment);
  if (!row || row.userId !== userId || row.alias !== alias) return;
  if (row.busyUntil > Date.now()) throw new Error("La conexión todavía está en curso.");
  await ctx.db.delete(row._id);
}

export const discardEnrollment = mutation({
  args: { environment: environmentValidator, alias: v.string() },
  handler: async (ctx, { environment, alias }) => clearDraft(ctx, environment, alias),
});
