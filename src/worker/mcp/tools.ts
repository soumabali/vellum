import { z } from "zod";
import { and, count, desc, eq, isNull } from "drizzle-orm";
import type { Context } from "hono";
import type { AppEnv } from "../env";
import { schema } from "../db";
import type { DesignSystem } from "../db/schema";
import { DESIGN_PRESETS, normalizeTokens } from "../../shared/tokens";
import { applyRulesPatch, applyTokensPatch, DescriptionSchema, NameSchema, RulesPatchSchema, TokensPatchSchema, validateDesignSystem } from "../../shared/dsSchema";
import { GUIDELINE_TOPICS, guidelines } from "../../shared/guidelines";
import { addVersion, getVersion, latestVersion, listVersions, recordCreate } from "../services/dsVersions";
import { compareTargets, previewUrl, PREVIEW_TTL } from "./preview";
import { checkDeck, describeUsage } from "../../shared/designUsage";
import { demoDocument } from "../../shared/demo";
import type { BearerAuth, Scope } from "./oauth";

export type ToolCtx = { c: Context<AppEnv>; auth: BearerAuth; origin: string };
export type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean; _meta?: Record<string, unknown> };
type Tool = {
  name: string; title: string; description: string; input: z.ZodObject; scope: Scope; write: boolean; readOnly: boolean;
  run: (ctx: ToolCtx, args: any) => Promise<ToolResult>;
};

export class ToolError extends Error {}
const MAX_DESIGN_SYSTEMS = 100;
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Use a design system id from list_design_systems");
const PRESET_NAMES = DESIGN_PRESETS.map((p) => p.name) as [string, ...string[]];

export const ok = (structured: Record<string, unknown>, text?: string): ToolResult => ({ content: [{ type: "text", text: text ?? JSON.stringify(structured, null, 2) }], structuredContent: structured });
export const fail = (message: string): ToolResult => ({ content: [{ type: "text", text: message }], isError: true });

/** Only the caller's own, non-Vellum-owned design systems are reachable, admins included. */
async function ownDs(ctx: ToolCtx, id: string): Promise<DesignSystem> {
  const [ds] = await ctx.c.var.db.select().from(schema.designSystems)
    .where(and(eq(schema.designSystems.id, id), eq(schema.designSystems.userId, ctx.auth.user.id), eq(schema.designSystems.vellumOwned, false), isNull(schema.designSystems.deletedAt), isNull(schema.designSystems.deletedAt))).limit(1);
  if (!ds) throw new ToolError(`Design system ${id} not found among your design systems. Call list_design_systems for valid ids.`);
  return ds;
}

/** Public view of tokens: logo image URLs are reduced to "uploaded or not". */
function publicTokens(t: unknown) {
  const tokens = normalizeTokens(t);
  const { lightUrl, darkUrl, ...logo } = tokens.logo;
  return { ...tokens, logo: { ...logo, hasLogoForDarkBackgrounds: !!lightUrl, hasLogoForLightBackgrounds: !!darkUrl } };
}
const statusOf = (ds: DesignSystem, v: number) => (v === ds.draftVersion ? "draft" : v === ds.activeVersion ? "active" : "history");
const summary = (ds: DesignSystem) => ({
  id: ds.id, name: ds.name, description: ds.description, origin: ds.origin, activeVersion: ds.activeVersion, draftVersion: ds.draftVersion,
  usedAsVellumTemplate: !!ds.templateUsedAt, updatedAt: ds.updatedAt.toISOString(),
});

const TOPIC = z.enum(["all", ...GUIDELINE_TOPICS]);

export const TOOLS: Tool[] = [
  {
    name: "get_guidelines", title: "Get Vellum design guidelines", scope: "design_systems:read", write: false, readOnly: true,
    description: "Vellum's design knowledge for building design systems: the token format and limits, installed fonts, color/contrast rules, slide layouts, freeform block types, motion presets, rules/components format, principles, do/don't, base presets and the recommended workflow. Call this first (topic 'overview' or 'tokens') before creating or editing a design system.",
    input: z.object({ topic: TOPIC.default("overview").describe("Which section to return; 'all' returns everything (long).") }).strict(),
    run: async (_ctx, a: { topic: z.infer<typeof TOPIC> }) => ({ content: [{ type: "text", text: guidelines(a.topic) }], structuredContent: { topic: a.topic, topics: ["all", ...GUIDELINE_TOPICS] } }),
  },
  {
    name: "list_design_systems", title: "List my design systems", scope: "design_systems:read", write: false, readOnly: true,
    description: "Lists the signed-in user's own Vellum design systems (id, name, description, active and draft version numbers). Use the ids with the other tools.",
    input: z.object({}).strict(),
    run: async (ctx) => {
      const rows = await ctx.c.var.db.select().from(schema.designSystems).where(and(eq(schema.designSystems.userId, ctx.auth.user.id), eq(schema.designSystems.vellumOwned, false), isNull(schema.designSystems.deletedAt))).orderBy(desc(schema.designSystems.updatedAt)).limit(MAX_DESIGN_SYSTEMS);
      return ok({ designSystems: rows.map(summary), count: rows.length });
    },
  },
  {
    name: "get_design_system", title: "Get a design system", scope: "design_systems:read", write: false, readOnly: true,
    description: "Returns one of the user's design systems: name, description, full tokens and rules/components, for the newest version (the draft if one is pending) or a specific version number.",
    input: z.object({ id: uuid, version: z.number().int().min(1).optional().describe("Defaults to the newest version (draft if pending).") }).strict(),
    run: async (ctx, a: { id: string; version?: number }) => {
      const ds = await ownDs(ctx, a.id);
      const v = a.version ? await getVersion(ctx.c.var.db, ds, a.version) : await latestVersion(ctx.c.var.db, ds);
      if (!v) throw new ToolError(`Version ${a.version} does not exist. Call list_versions.`);
      return ok({ ...summary(ds), version: v.version, status: statusOf(ds, v.version), name: v.name, description: v.description, tokens: publicTokens(v.tokens), rules: v.rules });
    },
  },
  {
    name: "list_versions", title: "List versions", scope: "design_systems:read", write: false, readOnly: true,
    description: "Version history of one design system (newest first) with status (active, draft, history), source and note.",
    input: z.object({ id: uuid }).strict(),
    run: async (ctx, a: { id: string }) => {
      const ds = await ownDs(ctx, a.id);
      const versions = await listVersions(ctx.c.var.db, ds);
      return ok({ id: ds.id, activeVersion: ds.activeVersion, draftVersion: ds.draftVersion, versions: versions.slice(0, 50).map((v) => ({ version: v.version, status: statusOf(ds, v.version), source: v.source, note: v.note, createdBy: v.createdBy, createdAt: v.createdAt.toISOString() })) });
    },
  },
  {
    name: "create_design_system", title: "Create a design system", scope: "design_systems:write", write: true, readOnly: false,
    description: "Creates a new design system for the user, starting from a base preset and applying optional token overrides, rules and components. Fonts not installed are mapped to the closest installed family (reported in notes). Returns the id, validation results and next steps. It is immediately available in the user's Vellum account.",
    input: z.object({
      name: NameSchema.describe("Short name, e.g. 'Acme Brand 2027'"),
      description: DescriptionSchema.optional().describe("One sentence on mood and intended use"),
      base_preset: z.enum(PRESET_NAMES).optional().describe("Starting point (default Midnight Editorial). See get_guidelines topic 'presets'."),
      tokens: TokensPatchSchema.optional().describe("Token overrides on top of the preset (see get_guidelines topic 'tokens')"),
      rules: RulesPatchSchema.optional().describe("Written rules and named components"),
    }).strict(),
    run: async (ctx, a: { name: string; description?: string; base_preset?: string; tokens?: z.infer<typeof TokensPatchSchema>; rules?: z.infer<typeof RulesPatchSchema> }) => {
      const db = ctx.c.var.db;
      const [{ n }] = await db.select({ n: count() }).from(schema.designSystems).where(and(eq(schema.designSystems.userId, ctx.auth.user.id), isNull(schema.designSystems.deletedAt)));
      if (n >= MAX_DESIGN_SYSTEMS) throw new ToolError(`You already have ${n} design systems (limit ${MAX_DESIGN_SYSTEMS}). Update an existing one instead.`);
      const preset = DESIGN_PRESETS.find((p) => p.name === a.base_preset) ?? DESIGN_PRESETS[0];
      const { tokens, notes } = applyTokensPatch(preset.tokens, a.tokens);
      const rules = applyRulesPatch({}, a.rules);
      const description = a.description ?? preset.description;
      const [ds] = await db.insert(schema.designSystems).values({ userId: ctx.auth.user.id, name: a.name, description, tokens, rules, origin: "mcp" }).returning();
      await recordCreate(db, ds, "mcp", ctx.auth.clientName);
      const validation = validateDesignSystem({ tokens, rules, description });
      return ok({ id: ds.id, name: ds.name, version: 1, status: "active", basePreset: preset.name, notes, validation,
        next: "Call validate_design_system / preview_design_system to review. Later edits with update_design_system are saved as drafts the user activates in Vellum." });
    },
  },
  {
    name: "update_design_system", title: "Update a design system (saves a draft)", scope: "design_systems:write", write: true, readOnly: false,
    description: "Applies a partial patch to one of the user's design systems and saves it as a new DRAFT version (built on the newest version). Decks keep using the active version until the user activates the draft in Vellum. tokens: only the fields you send change (arrays like colors.chart are replaced whole; tokens.usage and tokens.presets are replaced whole, null removes them). rules: each list you send replaces that list; send [] to clear. Returns the new version, changed paths, font-mapping notes and validation.",
    input: z.object({
      id: uuid,
      name: NameSchema.optional(), description: DescriptionSchema.optional(),
      tokens: TokensPatchSchema.optional(), rules: RulesPatchSchema.optional(),
      note: z.string().trim().max(300).optional().describe("What changed and why (shown in version history)"),
    }).strict(),
    run: async (ctx, a: { id: string; name?: string; description?: string; tokens?: z.infer<typeof TokensPatchSchema>; rules?: z.infer<typeof RulesPatchSchema>; note?: string }) => {
      if (!a.name && a.description === undefined && !a.tokens && !a.rules) throw new ToolError("Nothing to change: send at least one of name, description, tokens, rules.");
      const db = ctx.c.var.db;
      const ds = await ownDs(ctx, a.id);
      const base = await latestVersion(db, ds);
      if (!base) throw new ToolError("This design system has no versions; open it in Vellum once.");
      const { tokens, notes } = applyTokensPatch(base.tokens, a.tokens);
      const rules = applyRulesPatch(base.rules, a.rules);
      const data = { name: a.name ?? base.name, description: a.description ?? base.description, tokens, rules };
      const r = await addVersion(db, ds, data, { source: "mcp", activate: false, createdBy: ctx.auth.clientName, note: a.note });
      const changed = [...Object.entries(a.tokens ?? {}).flatMap(([k, v]) => (v === null ? [`tokens.${k} (removed)`] : Object.keys(v ?? {}).map((f) => `tokens.${k}.${f}`))), ...Object.keys(a.rules ?? {}).map((k) => `rules.${k}`), ...(a.name ? ["name"] : []), ...(a.description !== undefined ? ["description"] : [])];
      return ok({ id: ds.id, version: r.version.version, status: "draft", basedOn: base.version, activeVersion: ds.activeVersion, changed, notes, validation: validateDesignSystem(data),
        next: "Share preview_design_system with compare_with_previous=true; the user activates the draft in Vellum › Design systems." });
    },
  },
  {
    name: "validate_design_system", title: "Validate a design system", scope: "design_systems:read", write: false, readOnly: true,
    description: "Checks contrast (WCAG ratios for text, muted text, accent, chart colors), chart palette problems (a series equal or close to the text/background color, duplicates, fewer than 6 colors so c6 repeats c1), contradictions in usage/presets, and completeness (description, rules, components) and returns a score, the ratios and issues with the exact token to fix. Pass id (newest version, or version) to check a saved design system, or tokens to check a candidate patch on top of a preset before saving.",
    input: z.object({
      id: uuid.optional(), version: z.number().int().min(1).optional(),
      tokens: TokensPatchSchema.optional().describe("Candidate token patch (when no id), applied on base_preset"),
      base_preset: z.enum(PRESET_NAMES).optional(),
    }).strict(),
    run: async (ctx, a: { id?: string; version?: number; tokens?: z.infer<typeof TokensPatchSchema>; base_preset?: string }) => {
      if (a.id) {
        const ds = await ownDs(ctx, a.id);
        const v = a.version ? await getVersion(ctx.c.var.db, ds, a.version) : await latestVersion(ctx.c.var.db, ds);
        if (!v) throw new ToolError("Version not found.");
        return ok({ id: ds.id, version: v.version, status: statusOf(ds, v.version), ...validateDesignSystem(v) });
      }
      if (!a.tokens) throw new ToolError("Pass id (saved design system) or tokens (candidate patch).");
      const preset = DESIGN_PRESETS.find((p) => p.name === a.base_preset) ?? DESIGN_PRESETS[0];
      const { tokens, notes } = applyTokensPatch(preset.tokens, a.tokens);
      return ok({ candidate: true, basePreset: preset.name, notes, ...validateDesignSystem({ tokens, description: "-", rules: {} }) });
    },
  },
  {
    name: "preview_design_system", title: "Preview a design system", scope: "design_systems:read", write: false, readOnly: true,
    description: `Creates a short-lived link (valid ${PREVIEW_TTL / 60} minutes) to a sample deck rendered by the real Vellum renderer with the design system's newest version (the draft, if pending). compare_with_previous=true opens a side-by-side view with the previous version (the active one while a draft is pending). Give the link to the user; no sign-in needed while it is valid.`,
    input: z.object({ id: uuid, compare_with_previous: z.boolean().default(false) }).strict(),
    run: async (ctx, a: { id: string; compare_with_previous: boolean }) => {
      const ds = await ownDs(ctx, a.id);
      const { latest, previous } = await compareTargets(ctx.c.var.db, ds);
      const { url, expiresAt } = await previewUrl(ctx.c.env, ctx.origin, ds, a.compare_with_previous && previous != null);
      const latestRow = await getVersion(ctx.c.var.db, ds, latest);
      const t = normalizeTokens(latestRow?.tokens);
      const sample = checkDeck(demoDocument(ds.name.slice(0, 40)), t);
      const consistency = { note: "Deterministic consistency check of the sample deck rendered with this version (usage limits and presets applied).", warnings: sample.warnings, infos: sample.infos, issues: sample.issues.slice(0, 10), enforced: describeUsage(t) };
      return ok({ url, expiresAt: expiresAt.toISOString(), latestVersion: latest, latestStatus: statusOf(ds, latest), previousVersion: previous, comparing: a.compare_with_previous && previous != null, consistency },
        `Preview (expires ${expiresAt.toISOString()}): ${url}\nShows version ${latest} (${statusOf(ds, latest)})${a.compare_with_previous && previous != null ? ` next to version ${previous}` : ""}.`);
    },
  },
  {
    name: "list_insights", title: "Design insights", scope: "design_systems:read", write: false, readOnly: true,
    description: "Anonymised design patterns Vellum has learned from analysed decks across all users: most common strong components, layout patterns, strengths, fonts and palette colors, plus the structure of the highest-rated examples. No owner, deck or content information is included. Use it for inspiration.",
    input: z.object({ limit: z.number().int().min(1).max(20).default(10).describe("Number of top examples") }).strict(),
    run: async (ctx, a: { limit: number }) => {
      const rows = await ctx.c.var.db.select({ strengths: schema.insightNotes.strengths, components: schema.insightNotes.components, layoutPatterns: schema.insightNotes.layoutPatterns,
        palette: schema.insightNotes.palette, fonts: schema.insightNotes.fonts, qualityScore: schema.insightNotes.qualityScore }).from(schema.insightNotes).orderBy(desc(schema.insightNotes.createdAt)).limit(500);
      const clean = (s: unknown) => (typeof s === "string" ? s.replace(/https?:\/\/\S+|\S+@\S+/g, "").replace(/\s+/g, " ").trim().slice(0, 120) : "");
      const top = (key: "strengths" | "components" | "layoutPatterns" | "fonts" | "palette", n = 12) => {
        const m = new Map<string, number>();
        for (const r of rows) for (const x of new Set((r[key] as unknown[]).map(clean).filter(Boolean))) m.set(x, (m.get(x) ?? 0) + 1);
        return [...m.entries()].sort((x, y) => y[1] - x[1]).slice(0, n).map(([value, count]) => ({ value, count }));
      };
      const examples = [...rows].sort((x, y) => y.qualityScore - x.qualityScore).slice(0, a.limit).map((r) => ({
        qualityScore: r.qualityScore, components: (r.components as unknown[]).map(clean).filter(Boolean).slice(0, 8), layoutPatterns: (r.layoutPatterns as unknown[]).map(clean).filter(Boolean).slice(0, 8),
        strengths: (r.strengths as unknown[]).map(clean).filter(Boolean).slice(0, 6), fonts: (r.fonts as unknown[]).map(clean).filter(Boolean).slice(0, 4), palette: (r.palette as unknown[]).map(clean).filter(Boolean).slice(0, 8),
      }));
      const avg = rows.length ? Math.round(rows.reduce((s, r) => s + r.qualityScore, 0) / rows.length) : null;
      return ok({ analysedDecks: rows.length, averageQuality: avg, topComponents: top("components"), topLayoutPatterns: top("layoutPatterns"), topStrengths: top("strengths"), topFonts: top("fonts", 10), topPaletteColors: top("palette", 16), examples });
    },
  },
  {
    name: "search", title: "Search design systems and guidelines", scope: "design_systems:read", write: false, readOnly: true,
    description: "Searches the user's design systems (name, description) and Vellum's guideline topics. Returns ids usable with fetch.",
    input: z.object({ query: z.string().trim().max(200).describe("Search words; empty lists everything") }).strict(),
    run: async (ctx, a: { query: string }) => {
      const q = a.query.toLowerCase();
      const rows = await ctx.c.var.db.select().from(schema.designSystems).where(and(eq(schema.designSystems.userId, ctx.auth.user.id), eq(schema.designSystems.vellumOwned, false), isNull(schema.designSystems.deletedAt))).orderBy(desc(schema.designSystems.updatedAt)).limit(MAX_DESIGN_SYSTEMS);
      const words = q.split(/\s+/).filter(Boolean);
      const hit = (s: string) => !words.length || words.some((w) => s.toLowerCase().includes(w));
      const results = [
        ...rows.filter((r) => hit(`${r.name} ${r.description}`)).map((r) => ({ id: `ds:${r.id}`, title: `Design system: ${r.name}`, url: `${ctx.origin}/design-systems/${r.id}` })),
        ...GUIDELINE_TOPICS.filter((t) => hit(`${t} guideline guidelines design ${guidelines(t).slice(0, 400)}`)).map((t) => ({ id: `guide:${t}`, title: `Vellum guidelines: ${t}`, url: `${ctx.origin}/settings/mcp` })),
      ].slice(0, 30);
      return ok({ results });
    },
  },
  {
    name: "fetch", title: "Fetch a design system or guideline", scope: "design_systems:read", write: false, readOnly: true,
    description: "Fetches the full text of a search result by id (ds:<uuid> or guide:<topic>).",
    input: z.object({ id: z.string().trim().max(80) }).strict(),
    run: async (ctx, a: { id: string }) => {
      const [kind, ref] = [a.id.split(":")[0], a.id.slice(a.id.indexOf(":") + 1)];
      if (kind === "guide" && (GUIDELINE_TOPICS as readonly string[]).includes(ref)) {
        const doc = { id: a.id, title: `Vellum guidelines: ${ref}`, text: guidelines(ref as (typeof GUIDELINE_TOPICS)[number]), url: `${ctx.origin}/settings/mcp`, metadata: { kind: "guideline" } };
        return ok(doc, JSON.stringify(doc));
      }
      if (kind === "ds" && uuid.safeParse(ref).success) {
        const ds = await ownDs(ctx, ref);
        const v = await latestVersion(ctx.c.var.db, ds);
        const doc = { id: a.id, title: `Design system: ${ds.name}`, text: JSON.stringify({ name: v?.name, description: v?.description, version: v?.version, status: v && statusOf(ds, v.version), tokens: publicTokens(v?.tokens), rules: v?.rules }, null, 2), url: `${ctx.origin}/design-systems/${ds.id}`, metadata: { kind: "design_system" } };
        return ok(doc, JSON.stringify(doc));
      }
      throw new ToolError("Unknown id. Use ids returned by search.");
    },
  },
];

export const toolJsonSchema = (t: Tool) => {
  const s = z.toJSONSchema(t.input, { io: "input" }) as Record<string, unknown>;
  delete s.$schema;
  return s;
};
