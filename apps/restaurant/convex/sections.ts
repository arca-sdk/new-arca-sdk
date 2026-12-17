import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, type QueryCtx } from "./_generated/server";
import { requireCashier } from "./auth";

async function validateSectionName(
  ctx: QueryCtx,
  orgId: string,
  input: string,
  sectionId?: Id<"sections">,
) {
  const name = input.trim();
  if (name.length === 0) {
    throw new Error("El nombre de la sección no puede estar vacío.");
  }
  const existing = await ctx.db
    .query("sections")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .collect();
  const normalized = name.toLowerCase();
  if (existing.some((s) => s._id !== sectionId && s.name.toLowerCase() === normalized)) {
    throw new Error(`Ya existe una sección llamada "${name}".`);
  }
  return name;
}

export const createSection = mutation({
  args: { name: v.string() },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    const name = await validateSectionName(ctx, orgId, args.name);
    return await ctx.db.insert("sections", { orgId, name });
  },
});

export const renameSection = mutation({
  args: { sectionId: v.id("sections"), name: v.string() },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    const section = await ctx.db.get(args.sectionId);
    if (!section || section.orgId !== orgId) {
      throw new Error("Sección inexistente.");
    }
    const name = await validateSectionName(ctx, orgId, args.name, args.sectionId);
    await ctx.db.patch(args.sectionId, { name });
  },
});

/**
 * Deletes a section and its tables. Refuses while any table is in use so an
 * open order can never end up pointing at a deleted table.
 */
export const deleteSection = mutation({
  args: { sectionId: v.id("sections") },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    const section = await ctx.db.get(args.sectionId);
    if (!section || section.orgId !== orgId) {
      throw new Error("Sección inexistente.");
    }
    const tables = await ctx.db
      .query("tables")
      .withIndex("by_section", (q) => q.eq("sectionId", args.sectionId))
      .collect();
    if (tables.some((t) => t.state !== "available")) {
      throw new Error(
        "No se puede eliminar la sección: tiene mesas ocupadas o por cobrar.",
      );
    }
    for (const table of tables) {
      await ctx.db.delete(table._id);
    }
    const drafts = await ctx.db
      .query("layoutDrafts")
      .withIndex("by_section", (q) => q.eq("sectionId", args.sectionId))
      .collect();
    for (const draft of drafts) await ctx.db.delete(draft._id);
    await ctx.db.delete(args.sectionId);
  },
});
