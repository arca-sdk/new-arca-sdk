import { v } from "convex/values";
import { requireUserId } from "./auth";
import { scaleTemplateValidator } from "./schema";
import { mutation, query } from "./_generated/server";
import { validateScaleTemplate } from "../src/lib/barcodes";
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
