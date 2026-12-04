import { z } from "zod";
import layoutsRegistry from "./registry/layouts.json";

/** Bump when the document shape changes; add a migration in migrateDocument(). */
export const SCHEMA_VERSION = 1;

export const LAYOUT_IDS = layoutsRegistry.map((l) => l.id);

const str = (max: number) => z.string().max(max);

export const BulletSchema = z.object({
  text: str(240),
  detail: str(400).optional(),
  icon: str(80).optional(), // asset id, e.g. "rocket", "ph:rocket", "lu:rocket", "ua:activity"
  label: str(40).optional(),
});
export const ColumnSchema = z.object({
  title: str(120),
  body: str(500).optional(),
  icon: str(80).optional(),
  bullets: z.array(str(200)).max(6).optional(),
});
export const StatSchema = z.object({
  value: str(24),
  label: str(120),
  detail: str(240).optional(),
  icon: str(80).optional(),
  trend: z.enum(["up", "down", "flat"]).optional(),
});
export const ChartSchema = z.object({
  type: z.enum(["bar", "hbar", "line", "area", "donut"]),
  labels: z.array(str(40)).min(1).max(24),
  series: z.array(z.object({ name: str(60), values: z.array(z.number()).max(24) })).min(1).max(5),
  unit: str(12).optional(),
  caption: str(200).optional(),
  highlight: z.number().int().min(0).optional(),
});
export const SideSchema = z.object({ title: str(80), points: z.array(str(200)).max(6), tone: z.enum(["positive", "negative", "neutral"]).optional() });

export const SlideSchema = z.object({
  id: z.string().min(1).max(40),
  layout: z.string(),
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
  background: z.enum(["default", "surface", "accent", "inverse"]).optional(),
  transition: z.string().optional(),
  notes: str(2000).optional(),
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

/** Upgrade older documents in place; v1 is the first version. */
export function migrateDocument(doc: unknown): PresentationDocument {
  const d = (doc ?? {}) as Record<string, unknown>;
  const v = typeof d.schema_version === "number" ? d.schema_version : 1;
  if (v === SCHEMA_VERSION) return DocumentSchema.parse({ ...d, schema_version: SCHEMA_VERSION });
  throw new Error(`Unsupported presentation schema_version ${v}`);
}

/** One line per slide; what the model sees for slides that are not in focus. */
export function outline(doc: PresentationDocument) {
  return doc.slides.map((s, i) => {
    const bits = [s.title, s.subtitle ?? s.body ?? s.quote?.text ?? s.stats?.map((x) => `${x.value} ${x.label}`).join("; ") ?? s.chart?.caption ?? s.bullets?.map((b) => b.text).join("; ")]
      .filter(Boolean).join(" | ");
    return { n: i + 1, id: s.id, layout: s.layout, summary: bits.length > 140 ? bits.slice(0, 137) + "..." : bits };
  });
}
