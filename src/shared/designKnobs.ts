import { z } from "zod";

/**
 * Optional, design-system-owned constraints (tokens.usage) and component style presets (tokens.presets).
 * Both are absent by default: a design system without them renders and generates exactly as before
 * (Vellum's expressive house style). When present they win over the house style, everywhere:
 * the AI prompt describes them, the patch normalizer and the renderer enforce the hard ones, and the
 * deck consistency checker measures against them.
 * Leaf module (zod only) so tokens.ts, document.ts and the MCP schema can all import it.
 */
export const BACKGROUND_IDS = ["default", "surface", "accent", "inverse", "gradient", "aurora", "dots", "grid", "image"] as const;
export type BackgroundId = (typeof BACKGROUND_IDS)[number];
export const CARD_STYLE_IDS = ["outline", "solid", "soft", "flat"] as const; // fixed layouts' `cards` field
export const FREEFORM_CARD_VARIANTS = ["outline", "solid", "glass", "flat"] as const; // freeform card block variants
export const CARD_FILL_GROUPS = ["accent", "inverse", "chart"] as const; // solid card fills a design system can block
export const CHART_TONES = ["c1", "c2", "c3", "c4", "c5", "c6"] as const;

const bg = z.enum(BACKGROUND_IDS);
const int = (min: number, max: number) => z.number().int().min(min).max(max);
const limitShape = Object.fromEntries(BACKGROUND_IDS.map((b) => [b, int(0, 60).optional()])) as Record<BackgroundId, z.ZodOptional<z.ZodNumber>>;

export const UsageSchema = z.object({
  backgrounds: z.array(bg).min(1).max(BACKGROUND_IDS.length).optional()
    .describe(`Allowed slide backgrounds (allowlist). Omit to allow all: ${BACKGROUND_IDS.join(", ")}. A disallowed background is replaced by the nearest allowed one.`),
  backgroundLimits: z.object(limitShape).partial().strict().optional()
    .describe("Max slides per deck for a background, e.g. {\"inverse\": 1, \"accent\": 1}. Extra slides fall back to the nearest allowed background."),
  blockedCardFills: z.array(z.enum(CARD_FILL_GROUPS)).max(CARD_FILL_GROUPS.length).optional()
    .describe("Solid card fills that are not allowed: accent (accent-colored panel), inverse (text-colored panel), chart (c1-c6 panels). Blocked fills render as an outlined card in that color."),
  maxAccentFills: int(0, 60).optional().describe("Deck consistency check: max accent-filled cards + accent slides per deck (default 2)."),
  maxEqualCards: int(2, 12).optional().describe("Deck consistency check: max same-size cards on one slide (default 5)."),
  maxLayoutRepeats: int(1, 20).optional().describe("Deck consistency check: max uses of one fixed layout+variant per deck (default 1 for comparison, 2 otherwise)."),
  maxWordsPerSlide: int(20, 400).optional().describe("Deck consistency check: words per slide before it counts as dense (default 80)."),
  maxBackgroundKinds: int(1, 9).optional().describe("Deck consistency check: max different backgrounds per deck (default 4)."),
}).strict();
export type DesignUsage = z.infer<typeof UsageSchema>;

const callTones = ["default", "surface", "soft", "accent", "inverse"] as const;
export const PresetsSchema = z.object({
  kpi: z.object({
    variant: z.enum(["cards", "plain"]).describe("stat layout variant"),
    cards: z.enum(CARD_STYLE_IDS).describe("stat card surface"),
    tone: z.enum(["accent", "default", "muted", ...CHART_TONES]).describe("number color of freeform stat blocks"),
    maxItems: int(1, 4),
  }).partial().strict().optional(),
  comparison: z.object({
    variant: z.enum(["cards", "split"]),
    background: bg.describe("default background of comparison slides"),
    maxPoints: int(2, 8),
  }).partial().strict().optional(),
  process: z.object({
    visual: z.enum(["steps", "flow"]).describe("preferred block for processes (AI guidance)"),
    direction: z.enum(["row", "column"]).describe("default direction of steps and flow diagrams"),
    numbered: z.boolean().describe("true = step nodes always show 1, 2, 3 instead of icons"),
    maxItems: int(2, 8),
  }).partial().strict().optional(),
  timeline: z.object({
    variant: z.enum(["horizontal", "vertical"]),
    maxItems: int(3, 6),
  }).partial().strict().optional(),
  callout: z.object({
    variant: z.enum(FREEFORM_CARD_VARIANTS).describe("look of the focal/highlighted card"),
    tone: z.enum(callTones).describe("color of the focal/highlighted card"),
  }).partial().strict().optional(),
  chart: z.object({
    variant: z.enum(["side", "wide"]),
    maxSeries: int(1, 6),
  }).partial().strict().optional(),
  cards: z.object({
    variant: z.enum(FREEFORM_CARD_VARIANTS).describe("default freeform card variant"),
    style: z.enum(CARD_STYLE_IDS).describe("default card style of fixed layouts"),
    columns: z.enum(["cards", "plain", "filled"]).describe("default two_column variant"),
    maxItems: int(2, 8),
  }).partial().strict().optional(),
}).strict();
export type DesignPresets = z.infer<typeof PresetsSchema>;

/** Drops undefined keys and empty objects so an editor that clears every field leaves no trace. */
export function pruneEmpty<T>(v: T): T | undefined {
  if (Array.isArray(v)) return v;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      const p = pruneEmpty(x);
      if (p !== undefined) out[k] = p;
    }
    return (Object.keys(out).length ? out : undefined) as T | undefined;
  }
  return v === null ? undefined : v;
}
