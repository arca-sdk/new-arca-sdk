import { v } from "convex/values";
import { requireUserId } from "./auth";
import { departmentValidator, scaleTemplateValidator } from "./schema";
import { mutation, query } from "./_generated/server";
import { validateScaleTemplate } from "../src/lib/barcodes";
import {
  DEFAULT_DEPARTMENTS,
  normalizeDepartmentKey,
  validateDepartments,
} from "../src/lib/departments";
import type { QueryCtx } from "./_generated/server";

async function settingsForUser(ctx: QueryCtx, userId: string) {
  return await ctx.db
    .query("posSettings")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();
}

/** The scale label layouts the POS should recognise; empty when none. */
export const getScaleTemplates = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const settings = await settingsForUser(ctx, userId);
    return settings?.scaleTemplates ?? [];
  },
});

/** Replaces the caller's scale label layouts (see src/lib/barcodes.ts). */
export const saveScaleTemplates = mutation({
  args: { templates: v.array(scaleTemplateValidator) },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const templates = args.templates.map((t) => ({
      ...t,
      template: t.template.trim().toUpperCase(),
    }));
    for (const template of templates) {
      const problem = validateScaleTemplate(template);
      if (problem) throw new Error(`${template.template}: ${problem}`);
    }
    if (new Set(templates.map((t) => t.template)).size !== templates.length) {
      throw new Error("Hay plantillas repetidas.");
    }
    const existing = await settingsForUser(ctx, userId);
    if (existing) {
      await ctx.db.patch(existing._id, { scaleTemplates: templates });
      return existing._id;
    }
    return await ctx.db.insert("posSettings", { userId, scaleTemplates: templates });
  },
});

/**
 * The department keys the register answers to (see src/lib/departments.ts):
 * the defaults until the caller saves a list of their own.
 */
export const getDepartments = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const settings = await settingsForUser(ctx, userId);
    return settings?.departments ?? [...DEFAULT_DEPARTMENTS];
  },
});

/** Replaces the caller's department keys; an empty list turns them off. */
export const saveDepartments = mutation({
  args: { departments: v.array(departmentValidator) },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const departments = args.departments.map((d) => ({
      key: normalizeDepartmentKey(d.key),
      name: d.name.trim(),
      ...(d.ivaRateId === undefined ? {} : { ivaRateId: d.ivaRateId }),
    }));
    const problem = validateDepartments(departments);
    if (problem) throw new Error(problem);
    const existing = await settingsForUser(ctx, userId);
    if (existing) {
      await ctx.db.patch(existing._id, { departments });
      return existing._id;
    }
    return await ctx.db.insert("posSettings", {
      userId,
      scaleTemplates: [],
      departments,
    });
  },
});

/** When shelf labels were last sent to print, or null for never. */
export const getLabelsPrintedAt = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const settings = await settingsForUser(ctx, userId);
    return settings?.labelsPrintedAt ?? null;
  },
});

/**
 * Records that shelf labels were just printed, so the labels page can list
 * only what changed afterwards (see labelChangedAt in the schema).
 */
export const markLabelsPrinted = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const labelsPrintedAt = Date.now();
    const existing = await settingsForUser(ctx, userId);
    if (existing) {
      await ctx.db.patch(existing._id, { labelsPrintedAt });
      return labelsPrintedAt;
    }
    await ctx.db.insert("posSettings", {
      userId,
      scaleTemplates: [],
      labelsPrintedAt,
    });
    return labelsPrintedAt;
  },
});
