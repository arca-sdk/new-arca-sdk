import { v } from "convex/values";
import { requireOrgId } from "./auth";
import { departmentValidator, scaleTemplateValidator } from "./schema";
import { mutation, query } from "./_generated/server";
import { validateScaleTemplate, type ScaleTemplate } from "../src/lib/barcodes";
import {
  DEFAULT_DEPARTMENTS,
  normalizeDepartmentKey,
  validateDepartments,
} from "../src/lib/departments";
import type { QueryCtx } from "./_generated/server";

async function settingsForOrg(ctx: QueryCtx, orgId: string) {
  return await ctx.db
    .query("posSettings")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .unique();
}

/** The business's scale label layouts; empty when none. */
export async function scaleTemplatesForOrg(
  ctx: QueryCtx,
  orgId: string,
): Promise<ScaleTemplate[]> {
  const settings = await settingsForOrg(ctx, orgId);
  return settings?.scaleTemplates ?? [];
}

/** The scale label layouts the POS should recognise; empty when none. */
export const getScaleTemplates = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    return await scaleTemplatesForOrg(ctx, orgId);
  },
});

/** Replaces the caller's scale label layouts (see src/lib/barcodes.ts). */
export const saveScaleTemplates = mutation({
  args: { templates: v.array(scaleTemplateValidator) },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const templates = args.templates.map(
      ({ catalogPrefix, ...t }): ScaleTemplate => ({
        ...t,
        template: t.template.trim().toUpperCase(),
        ...(catalogPrefix === undefined
          ? {}
          : { catalogPrefix: catalogPrefix.trim() }),
      }),
    );
    for (const template of templates) {
      const problem = validateScaleTemplate(template);
      if (problem) throw new Error(`${template.template}: ${problem}`);
    }
    if (new Set(templates.map((t) => t.template)).size !== templates.length) {
      throw new Error("Hay plantillas repetidas.");
    }
    const existing = await settingsForOrg(ctx, orgId);
    if (existing) {
      await ctx.db.patch(existing._id, { scaleTemplates: templates });
      return existing._id;
    }
    return await ctx.db.insert("posSettings", { orgId, scaleTemplates: templates });
  },
});

/**
 * The department keys the register answers to (see src/lib/departments.ts):
 * the defaults until the caller saves a list of their own.
 */
export const getDepartments = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    const settings = await settingsForOrg(ctx, orgId);
    return settings?.departments ?? [...DEFAULT_DEPARTMENTS];
  },
});

/** Replaces the caller's department keys; an empty list turns them off. */
export const saveDepartments = mutation({
  args: { departments: v.array(departmentValidator) },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const departments = args.departments.map((d) => ({
      key: normalizeDepartmentKey(d.key),
      name: d.name.trim(),
      ...(d.ivaRateId === undefined ? {} : { ivaRateId: d.ivaRateId }),
    }));
    const problem = validateDepartments(departments);
    if (problem) throw new Error(problem);
    const existing = await settingsForOrg(ctx, orgId);
    if (existing) {
      await ctx.db.patch(existing._id, { departments });
      return existing._id;
    }
    return await ctx.db.insert("posSettings", {
      orgId,
      scaleTemplates: [],
      departments,
    });
  },
});
