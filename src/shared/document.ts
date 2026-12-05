import { z } from "zod";
import layoutsRegistry from "./registry/layouts.json";
import { BulletSchema, ChartSchema, ColumnSchema, SideSchema, StatSchema, str } from "./primitives";
import { BlockSchema, MAX_BLOCKS, blockSummary, checkBlocks } from "./freeform";
import { ARRANGEMENTS } from "./compose";

export { BulletSchema, ChartSchema, ColumnSchema, SideSchema, StatSchema };

/**
 * Bump when the document shape changes; add a migration in migrateDocument().
 *  v1: fixed layouts only.
 *  v2: adds the freeform layout (blocks), slide variant/align/density/cards, extra background variants.
 *      All v2 additions are optional, so a v1 document is already a valid v2 document.
 */
export const SCHEMA_VERSION = 2;

export const LAYOUT_IDS = layoutsRegistry.map((l) => l.id) as [string, ...string[]];
/** Allowed `variant` values per layout, from the layout registry. */
export const LAYOUT_VARIANTS: Record<string, string[]> = Object.fromEntries(layoutsRegistry.map((l) => [l.id, ((l as { variants?: string[] }).variants ?? [])]));
export const BACKGROUNDS = ["default", "surface", "accent", "inverse", "gradient", "aurora", "dots", "grid", "image"] as const;
export const DENSITIES = ["compact", "comfortable", "airy"] as const;
export const CARD_STYLES = ["outline", "solid", "soft", "flat"] as const;

export const SlideShape = z.object({
  id: z.string().min(1).max(40),
  layout: z.enum(LAYOUT_IDS, { error: () => `layout must be one of: ${LAYOUT_IDS.join(", ")}` }),
  eyebrow: str(80).optional(),
  title: str(200).optional(),
  subtitle: str(300).optional(),
  body: str(900).optional(),
  bullets: z.array(BulletSchema).max(8).optional(),
  columns: z.array(ColumnSchema).max(4).optional(),
  media: z.object({ asset: str(500).optional(), icon: str(80).optional(), alt: str(200).optional(), caption: str(200).optional(), side: z.enum(["left", "right"]).optional() }).optional(),
  quote: z.object({ text: str(500), author: str(80).optional(), role: str(120).optional() }).optional(),
  stats: z.array(StatSchema).max(4).optional(),
  chart: ChartSchema.optional(),
  comparison: z.object({ left: SideSchema, right: SideSchema, verdict: str(240).optional() }).optional(),
  cta: z.object({ text: str(80), url: str(300).optional() }).optional(),
  background: z.enum(BACKGROUNDS).optional(),
  backgroundImage: str(500).optional(), // used when background is "image" (uploaded /media/ URL or https URL)
  variant: str(24).optional(), // layout-specific look, see LAYOUT_VARIANTS
  align: z.enum(["left", "center"]).optional(), // title, section, quote, closing
  density: z.enum(DENSITIES).optional(), // slide padding/gap
  cards: z.enum(CARD_STYLES).optional(), // card/stat surface style for this slide
  blocks: z.array(BlockSchema).max(MAX_BLOCKS).optional(), // freeform layout only
  arrange: z.enum(ARRANGEMENTS).optional(), // freeform only: the engine places blocks that have no col/row/w/h
  transition: z.string().optional(),
  notes: str(2000).optional(),
});

/** Cross-field rules. Kept separate from the shape so SlideShape can still be extended. */
export const SlideSchema = SlideShape.superRefine((s, ctx) => {
  const add = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  if (s.variant !== undefined && s.variant !== "default") {
    const allowed = LAYOUT_VARIANTS[s.layout] ?? [];
    if (!allowed.includes(s.variant)) add(["variant"], allowed.length ? `variant "${s.variant}" is not valid for layout "${s.layout}". Allowed: ${allowed.join(", ")}` : `layout "${s.layout}" has no variants`);
  }
  if (s.background === "image" && !s.backgroundImage) add(["backgroundImage"], `background "image" needs backgroundImage (an uploaded /media/ URL or https URL)`);
  if (s.layout === "freeform") {
    if (!s.blocks?.length) add(["blocks"], "layout \"freeform\" needs at least one block (see the freeform block catalogue)");
    else {
      const issues: { path: (string | number)[]; message: string }[] = [];
      checkBlocks(s.blocks, ["blocks"], issues);
      for (const i of issues) add(i.path, i.message);
    }
  } else if (s.blocks?.length) add(["blocks"], `blocks are only used by layout "freeform" (this slide uses "${s.layout}")`);
});
export type Slide = z.infer<typeof SlideSchema>;

export const DocumentSchema = z.object({
  schema_version: z.literal(SCHEMA_VERSION),
  title: str(200),
  slides: z.array(SlideSchema).max(60),
});
export type PresentationDocument = z.infer<typeof DocumentSchema>;

export function emptyDocument(title: string): PresentationDocument {
  return { schema_version: SCHEMA_VERSION, title, slides: [] };
}

/** Upgrade older documents; unknown future versions are rejected. */
export function migrateDocument(doc: unknown): PresentationDocument {
  const d = { ...((doc ?? {}) as Record<string, unknown>) };
  let v = typeof d.schema_version === "number" ? d.schema_version : 1;
  if (v > SCHEMA_VERSION) throw new Error(`Unsupported presentation schema_version ${v}`);
  // v1 -> v2: only additive optional fields, so the content is unchanged; stamp the new version.
  if (v === 1) { v = 2; d.schema_version = 2; }
  return DocumentSchema.parse({ ...d, schema_version: SCHEMA_VERSION });
}

/** One line per slide; what the model sees for slides that are not in focus. */
export function outline(doc: PresentationDocument) {
  return doc.slides.map((s, i) => {
    const bits = s.layout === "freeform" ? blockSummary(s.blocks)
      : [s.title, s.subtitle ?? s.body ?? s.quote?.text ?? s.stats?.map((x) => `${x.value} ${x.label}`).join("; ") ?? s.chart?.caption ?? s.bullets?.map((b) => b.text).join("; ")].filter(Boolean).join(" | ");
    return { n: i + 1, id: s.id, layout: s.layout, ...(s.variant ? { variant: s.variant } : {}), summary: bits.length > 140 ? bits.slice(0, 137) + "..." : bits };
  });
}
