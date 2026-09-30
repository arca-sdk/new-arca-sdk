import { v } from "convex/values";
import { requireOrgId } from "./auth";
import { departmentValidator, scaleTemplateValidator } from "./schema";
import { mutation, query } from "./_generated/server";
import {
  migrationLinkProblem,
  planScaleMigration,
  preserveMigrationFields,
  validateScaleTemplate,
  type ScaleTemplate,
} from "../src/lib/barcodes";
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

/** A layout as typed, trimmed; the optional fields stay only when set. */
function normalizeTemplate({
  catalogPrefix,
  replaces,
  ...t
}: ScaleTemplate): ScaleTemplate {
  return {
    ...t,
    template: t.template.trim().toUpperCase(),
    ...(catalogPrefix === undefined
      ? {}
      : { catalogPrefix: catalogPrefix.trim() }),
    ...(replaces === undefined ? {} : { replaces }),
  };
}

/** Replaces the caller's scale label layouts (see src/lib/barcodes.ts). */
export const saveScaleTemplates = mutation({
  args: { templates: v.array(scaleTemplateValidator) },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const existing = await settingsForOrg(ctx, orgId);
    // A client that predates the migration fields saves the list without
    // them; that must not end a migration in progress.
    const templates = preserveMigrationFields(
      existing?.scaleTemplates ?? [],
      args.templates.map(normalizeTemplate),
    );
    for (const template of templates) {
      const problem = validateScaleTemplate(template);
      if (problem) throw new Error(`${template.template}: ${problem}`);
    }
    if (new Set(templates.map((t) => t.template)).size !== templates.length) {
      throw new Error("Hay plantillas repetidas.");
    }
    // A migration pair is only ever undone by removing the old layout (the
    // client drops the link with it); a link left dangling means the old
    // layout was edited instead, which would free both sides.
    const linkProblem = migrationLinkProblem(templates);
    if (linkProblem) throw new Error(linkProblem);
    if (existing) {
      await ctx.db.patch(existing._id, { scaleTemplates: templates });
      return existing._id;
    }
    return await ctx.db.insert("posSettings", { orgId, scaleTemplates: templates });
  },
});

/**
 * Moves the scale from one saved layout to another while the labels printed
 * with the old one still circulate (see planScaleMigration in
 * src/lib/barcodes.ts): the new layout goes next to the old one, keyed in
 * the catalog like it, or in its place when `replace` is set because the
 * old labels will be reprinted. Refuses a layout that would misread labels
 * and a second migration of a layout already paired with another.
 */
export const migrateScaleTemplate = mutation({
  args: {
    from: v.string(),
    to: scaleTemplateValidator,
    replace: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const settings = await settingsForOrg(ctx, orgId);
    const templates = settings?.scaleTemplates ?? [];
    const index = templates.findIndex((t) => t.template === args.from);
    if (!settings || index === -1) {
      throw new Error(`La plantilla ${args.from} ya no está cargada.`);
    }
    const plan = planScaleMigration(
      templates[index]!,
      normalizeTemplate(args.to),
      templates,
    );
    if (plan.kind === "invalid" || plan.kind === "incompatible") {
      throw new Error(plan.problem);
    }
    if (plan.kind === "reprint" && !args.replace) throw new Error(plan.problem);
    // Replacing leaves no pair behind: the old layout is gone for good.
    const { replaces: _gone, ...replacement } = plan.template;
    const next = args.replace
      ? [...templates.slice(0, index), replacement, ...templates.slice(index + 1)]
      : [
          ...templates.slice(0, index + 1),
          plan.template,
          ...templates.slice(index + 1),
        ];
    await ctx.db.patch(settings._id, { scaleTemplates: next });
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

/**
 * Whether a scan that did not reach the ticket stops the register with a
 * dialog (see scanErrorDialog in the schema); on until the caller turns it
 * off.
 */
export const getScanErrorDialog = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    const settings = await settingsForOrg(ctx, orgId);
    return settings?.scanErrorDialog ?? true;
  },
});

/** Turns the dialog for a scan that did not reach the ticket on or off. */
export const saveScanErrorDialog = mutation({
  args: { enabled: v.boolean() },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const existing = await settingsForOrg(ctx, orgId);
    if (existing) {
      await ctx.db.patch(existing._id, { scanErrorDialog: args.enabled });
      return existing._id;
    }
    return await ctx.db.insert("posSettings", {
      orgId,
      scaleTemplates: [],
      scanErrorDialog: args.enabled,
    });
  },
});
