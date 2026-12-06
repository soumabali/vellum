import { z } from "zod";
import motionRegistry from "./registry/motion.json";
import { DesignTokensSchema, deepMerge, luminance, normalizeTokens, type DesignTokens } from "./tokens";
import { closestFont } from "./ingest";
import { FONT_FAMILIES } from "./render/css";

/**
 * Strict, size-limited input shapes for design systems edited from outside the app (MCP).
 * Everything is data: hex colors, enums and bounded numbers. Fonts are mapped onto the installed families
 * (same mapping as HTML ingest); logo URLs cannot be set from outside (upload them in the app).
 */
const hex = z.string().regex(/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/, "Use a hex color like #1a2b3c");
const font = z.string().trim().min(1).max(60);
export const MOTION_IDS = motionRegistry.map((m) => m.id) as [string, ...string[]];
export const ICON_PACKS = ["ph", "lu"] as const;

export const TokensPatchSchema = z.object({
  colors: z.object({
    background: hex.describe("Slide canvas color"), surface: hex.describe("Cards and panels"), text: hex.describe("Main text"), muted: hex.describe("Secondary text"),
    accent: hex.describe("Brand/emphasis color"), accentContrast: hex.describe("Text on accent fills"),
    chart: z.array(hex).min(3).max(6).describe("3-6 data colors, first = most important series"),
  }).partial().strict(),
  typography: z.object({
    headingFont: font.describe(`One of: ${FONT_FAMILIES.join(", ")}. Other names are mapped to the closest installed family.`),
    bodyFont: font.describe("Same font list as headingFont"),
    baseSize: z.number().min(20).max(44).describe("Body size in px on the 1920x1080 canvas"),
    scale: z.number().min(1.1).max(1.6).describe("Modular type-scale ratio"),
    headingWeight: z.number().int().min(300).max(900), bodyWeight: z.number().int().min(300).max(700),
    headingTracking: z.number().min(-0.08).max(0.1).describe("em"), headingCase: z.enum(["none", "uppercase"]),
  }).partial().strict(),
  logo: z.object({ placement: z.enum(["none", "title_only", "all"]), position: z.enum(["top-left", "top-right", "bottom-left", "bottom-right"]), height: z.number().min(16).max(160) }).partial().strict(),
  layout: z.object({ margin: z.number().min(40).max(200), radius: z.number().min(0).max(48), density: z.enum(["compact", "comfortable", "airy"]), align: z.enum(["left", "center"]) }).partial().strict(),
  motion: z.object({ transition: z.enum(MOTION_IDS), duration: z.number().min(0).max(2000), stagger: z.boolean() }).partial().strict(),
  icons: z.object({ pack: z.enum(ICON_PACKS), style: z.enum(["outline", "solid", "duotone"]) }).partial().strict(),
  charts: z.object({ engine: z.enum(["svg", "chartjs"]), style: z.enum(["minimal", "bold", "soft"]), gridlines: z.boolean(), showValues: z.boolean() }).partial().strict(),
  images: z.object({ radius: z.number().min(0).max(64), overlay: z.enum(["none", "gradient", "tint"]), grayscale: z.boolean() }).partial().strict(),
  chrome: z.object({ pageNumbers: z.boolean(), footerText: z.string().max(80), progressBar: z.boolean() }).partial().strict(),
  background: z.object({ texture: z.enum(["none", "grain", "dots", "grid", "glow"]), accentSlides: z.boolean() }).partial().strict(),
}).partial().strict();
export type TokensPatch = z.infer<typeof TokensPatchSchema>;

const line = z.string().trim().min(1).max(240);
const list = z.array(line).max(12);
export const ComponentSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().min(1).max(400),
  usage: z.string().trim().max(240).optional(),
}).strict();
export const RulesPatchSchema = z.object({
  typography: list.describe("Type rules, e.g. 'Headlines in sentence case, max 8 words'"),
  layout: list.describe("Layout/composition rules"),
  do: list, dont: list,
  voice: list.describe("Tone of voice for slide copy"),
  components: z.array(ComponentSchema).max(20).describe("Named recurring components (e.g. 'KPI tile', 'Pull quote band')"),
}).partial().strict();
export type RulesPatch = z.infer<typeof RulesPatchSchema>;

export const NameSchema = z.string().trim().min(1).max(80);
export const DescriptionSchema = z.string().trim().max(300);

/** Merges a validated patch onto tokens. Fonts are mapped to installed families; mappings are reported. */
export function applyTokensPatch(base: unknown, patch: TokensPatch | undefined): { tokens: DesignTokens; notes: string[] } {
  const notes: string[] = [];
  const merged = deepMerge(normalizeTokens(base), patch ?? {}) as DesignTokens;
  for (const [key, role] of [["headingFont", "heading"], ["bodyFont", "body"]] as const) {
    const asked = patch?.typography?.[key];
    if (!asked) continue;
    const mapped = closestFont(asked, role);
    if (mapped !== asked) notes.push(`typography.${key}: "${asked}" is not installed; mapped to "${mapped}".`);
    merged.typography[key] = mapped;
  }
  const parsed = DesignTokensSchema.parse(merged);
  return { tokens: parsed, notes };
}

/** Rules: each key given replaces that list whole (send [] to clear it); keys not given are kept. */
export function applyRulesPatch(base: Record<string, unknown>, patch: RulesPatch | undefined): Record<string, unknown> {
  return { ...(base ?? {}), ...(patch ?? {}) };
}

export function contrast(a: string, b: string) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

export type Issue = { level: "error" | "warning" | "info"; path: string; message: string; suggestion?: string };
/** Contrast (WCAG 2.x ratios on the 1920x1080 canvas) and completeness checks. */
export function validateDesignSystem(input: { tokens: unknown; rules?: Record<string, unknown>; description?: string; name?: string }) {
  const issues: Issue[] = [];
  const t = normalizeTokens(input.tokens);
  const c = t.colors;
  const r = (x: number) => Math.round(x * 100) / 100;
  const need = (path: string, a: string, b: string, min: number, level: Issue["level"], what: string, suggestion: string) => {
    const k = contrast(a, b);
    if (k < min) issues.push({ level, path, message: `${what}: contrast ${r(k)}:1 (needs ${min}:1).`, suggestion });
    return k;
  };
  const ratios: Record<string, number> = {
    "text/background": r(need("colors.text", c.text, c.background, 4.5, "error", "Body text on the background", "Darken or lighten colors.text until it reaches 4.5:1.")),
    "text/surface": r(need("colors.surface", c.text, c.surface, 4.5, "error", "Text on cards (surface)", "Move colors.surface closer to the background tone.")),
    "muted/background": r(need("colors.muted", c.muted, c.background, 4.5, contrast(c.muted, c.background) < 3 ? "error" : "warning", "Secondary text on the background", "Raise colors.muted toward colors.text.")),
    // Accent fills mostly carry large/bold text (section slides, buttons, stats): 3:1 is the hard floor, 4.5:1 recommended.
    "accentContrast/accent": r(need("colors.accentContrast", c.accentContrast, c.accent, 4.5, contrast(c.accentContrast, c.accent) < 3 ? "error" : "warning", "Text on accent fills", "Use near-white or near-black for colors.accentContrast, or deepen the accent.")),
    "accent/background": r(need("colors.accent", c.accent, c.background, 3, "warning", "Accent elements on the background", "Pick a more saturated or darker/lighter accent.")),
  };
  if (contrast(c.surface, c.background) < 1.06) issues.push({ level: "info", path: "colors.surface", message: "Surface is almost identical to the background, so cards won't separate.", suggestion: "Offset colors.surface a few percent from the background." });
  c.chart.forEach((col, i) => { if (contrast(col, c.background) < 1.8) issues.push({ level: "warning", path: `colors.chart[${i}]`, message: `Chart color ${col} is hard to see on the background (${r(contrast(col, c.background))}:1).` }); });
  const lower = c.chart.map((x) => x.toLowerCase());
  if (new Set(lower).size !== lower.length) issues.push({ level: "warning", path: "colors.chart", message: "Chart palette has duplicate colors." });
  if (c.chart.length < 4) issues.push({ level: "info", path: "colors.chart", message: "Only 3 chart colors; 4-6 gives multi-series charts room." });
  if (!FONT_FAMILIES.includes(t.typography.headingFont)) issues.push({ level: "error", path: "typography.headingFont", message: `${t.typography.headingFont} is not installed.` });
  if (!FONT_FAMILIES.includes(t.typography.bodyFont)) issues.push({ level: "error", path: "typography.bodyFont", message: `${t.typography.bodyFont} is not installed.` });
  if (t.typography.baseSize < 24) issues.push({ level: "warning", path: "typography.baseSize", message: "Body text under 24px on a 1920px canvas is hard to read when projected." });
  if (t.typography.headingWeight < 500 && !/serif/i.test(t.typography.headingFont)) issues.push({ level: "info", path: "typography.headingWeight", message: "Light sans headings lose hierarchy; 600+ reads better." });
  const rules = input.rules ?? {};
  const has = (k: string) => Array.isArray(rules[k]) && (rules[k] as unknown[]).length > 0;
  if (!(input.description ?? "").trim()) issues.push({ level: "warning", path: "description", message: "No description. One sentence on mood and use helps people pick it." });
  if (!has("do") || !has("dont")) issues.push({ level: "info", path: "rules", message: "Add a few do / don't rules so decks stay on brand." });
  if (!has("typography")) issues.push({ level: "info", path: "rules.typography", message: "No typography rules yet (case, length, emphasis)." });
  if (!has("components")) issues.push({ level: "info", path: "rules.components", message: "No named components yet (e.g. KPI tile, quote band)." });
  const n = (l: Issue["level"]) => issues.filter((i) => i.level === l).length;
  const score = Math.max(0, 100 - 25 * n("error") - 8 * n("warning") - 2 * n("info"));
  return { ok: n("error") === 0, score, ratios, issues };
}
