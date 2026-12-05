import { z } from "zod";
import { createAdapter, type AiConfig } from "./adapter";
import { DesignTokensSchema, deepMerge, type DesignTokens } from "../../shared/tokens";
import { FONT_FAMILIES } from "../../shared/render/css";
import type { Extracted, Proposal } from "../../shared/ingest";

export const INGEST_SYSTEM = `You are a design-system analyst for Vellum, a presentation tool.
You receive CSS-derived measurements of an HTML slide deck (colors, fonts, type scale, spacing, radius, CSS variables, layout features, class vocabulary) and a heuristic first mapping to Vellum tokens.
You never see the deck's text and must not invent content. Work only with design patterns.
Tasks:
1. Give the design system a short evocative name (2-4 words) and a one-sentence description.
2. Return token overrides on top of the heuristic mapping, only where you are confident it is better. Colors are #rrggbb. Fonts must be one of: ${FONT_FAMILIES.join(", ")}.
3. Infer rules: typography, layout patterns, do and don't (each a short list of concrete statements).
4. Write an insight note for an internal design knowledge base: summary, strengths, unique components, layout patterns, quality score 0-100 (craft, consistency, hierarchy, restraint).
Answer with JSON only.`;

const List = z.array(z.string().max(240)).max(12).catch([]);
const AiAnswer = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(300).catch(""),
  tokens: z.record(z.string(), z.unknown()).catch({}),
  rules: z.object({ typography: List, layout: List, do: List, dont: List }).partial().catch({}),
  insight: z.object({ summary: z.string().max(600).catch(""), strengths: List, components: List, layoutPatterns: List, qualityScore: z.number().min(0).max(100).catch(50) }).partial().catch({}),
});

const SCHEMA = {
  type: "object", additionalProperties: false, required: ["name", "description", "tokens", "rules", "insight"],
  properties: {
    name: { type: "string" }, description: { type: "string" },
    tokens: { type: "object", description: "Partial Vellum DesignTokens overrides (colors, typography, layout, images, background)." },
    rules: { type: "object", properties: { typography: { type: "array", items: { type: "string" } }, layout: { type: "array", items: { type: "string" } }, do: { type: "array", items: { type: "string" } }, dont: { type: "array", items: { type: "string" } } } },
    insight: { type: "object", properties: { summary: { type: "string" }, strengths: { type: "array", items: { type: "string" } }, components: { type: "array", items: { type: "string" } }, layoutPatterns: { type: "array", items: { type: "string" } }, qualityScore: { type: "number" } } },
  },
};

export interface AiIngest { proposal: Proposal; insight: { summary: string; strengths: string[]; components: string[]; layoutPatterns: string[]; qualityScore: number } }

/** Uses the uploader's own AI settings. Returns null on any failure so the heuristic proposal is used. */
export async function aiIngest(cfg: AiConfig, x: Extracted, base: Proposal): Promise<AiIngest | null> {
  const adapter = createAdapter(cfg);
  const compact = { ...x, cssVars: x.cssVars.slice(0, 60), classVocabulary: x.classVocabulary.slice(0, 30) };
  const res = await adapter.complete({
    messages: [
      { role: "system", content: INGEST_SYSTEM },
      { role: "user", content: `<measurements>${JSON.stringify(compact)}</measurements>\n<heuristic_tokens>${JSON.stringify(base.tokens)}</heuristic_tokens>` },
    ],
    jsonSchema: cfg.capabilities.structuredOutputs === false ? undefined : { name: "design_ingest", schema: SCHEMA },
    maxOutputTokens: 4000,
  });
  let raw: unknown;
  try { raw = JSON.parse(res.content.replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { return null; }
  const a = AiAnswer.safeParse(raw);
  if (!a.success) return null;
  const merged = DesignTokensSchema.safeParse(deepMerge(base.tokens, a.data.tokens));
  const tokens: DesignTokens = merged.success ? merged.data : base.tokens;
  if (!FONT_FAMILIES.includes(tokens.typography.headingFont)) tokens.typography.headingFont = base.tokens.typography.headingFont;
  if (!FONT_FAMILIES.includes(tokens.typography.bodyFont)) tokens.typography.bodyFont = base.tokens.typography.bodyFont;
  const r = a.data.rules;
  return {
    proposal: {
      name: a.data.name, description: a.data.description || base.description, tokens,
      rules: { ...base.rules, ...(r.typography?.length ? { typography: r.typography } : {}), ...(r.layout?.length ? { layout: r.layout } : {}), ...(r.do?.length ? { do: r.do } : {}), ...(r.dont?.length ? { dont: r.dont } : {}), tokensFromAi: merged.success },
    },
    insight: {
      summary: a.data.insight.summary ?? "", strengths: a.data.insight.strengths ?? [], components: a.data.insight.components ?? [],
      layoutPatterns: a.data.insight.layoutPatterns ?? [], qualityScore: Math.round(a.data.insight.qualityScore ?? 50),
    },
  };
}
