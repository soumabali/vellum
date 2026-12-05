import { z } from "zod";
import { SlideSchema, SlideShape, DocumentSchema, type PresentationDocument, type Slide } from "./document";
import { fitBlocks, repairSlide } from "./freeform";
import { DesignTokensSchema, deepMerge, type DesignTokens } from "./tokens";

/**
 * What the model returns. It never writes HTML: it emits operations on the JSON document
 * (and optional tweaks to this presentation's copy of the design tokens).
 */
const SlideInput = SlideShape.extend({ id: z.string().max(40).optional() });

export const PatchOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set_title"), title: z.string().min(1).max(200) }),
  z.object({ op: z.literal("add_slide"), after: z.string().nullable().optional(), slide: SlideInput }),
  z.object({ op: z.literal("update_slide"), id: z.string(), set: z.record(z.string(), z.unknown()) }),
  z.object({ op: z.literal("replace_slide"), id: z.string(), slide: SlideInput }),
  z.object({ op: z.literal("remove_slide"), id: z.string() }),
  z.object({ op: z.literal("move_slide"), id: z.string(), after: z.string().nullable() }),
  z.object({ op: z.literal("set_tokens"), set: z.record(z.string(), z.unknown()) }),
]);
export type PatchOp = z.infer<typeof PatchOpSchema>;

export const ModelResponseSchema = z.object({
  reply: z.string().max(2000),
  ops: z.array(PatchOpSchema).max(80),
});
export type ModelResponse = z.infer<typeof ModelResponseSchema>;

export class PatchError extends Error {}

/**
 * Parses the model's JSON. Slides are repaired first (aliases, nulls, ranges: see repairSlide) so that harmless
 * slips do not cost a retry round-trip; whatever is still wrong is reported with allowed values.
 */
export function parseModelResponse(json: unknown): { response: ModelResponse; notes: string[] } {
  const notes: string[] = [];
  const j = json as { ops?: unknown };
  if (j && typeof j === "object" && Array.isArray(j.ops)) {
    j.ops = j.ops.map((raw) => {
      const op = raw as Record<string, unknown> | null;
      if (!op || typeof op !== "object") return raw;
      if ((op.op === "add_slide" || op.op === "replace_slide") && op.slide) {
        const r = repairSlide(op.slide);
        notes.push(...r.notes);
        return { ...op, slide: r.slide };
      }
      if (op.op === "update_slide" && op.set && typeof op.set === "object") {
        const entries = Object.entries(op.set as Record<string, unknown>);
        const removals = Object.fromEntries(entries.filter(([, v]) => v === null));
        const r = repairSlide(Object.fromEntries(entries.filter(([, v]) => v !== null)));
        notes.push(...r.notes);
        return { ...op, set: { ...(r.slide as object), ...removals } };
      }
      return raw;
    });
  }
  const parsed = ModelResponseSchema.safeParse(json);
  if (!parsed.success) throw new PatchError(formatIssues(parsed.error.issues as ZIssue[]));
  return { response: parsed.data, notes };
}

type ZIssue = { path: PropertyKey[]; message: string; code?: string; values?: unknown[]; keys?: string[]; input?: unknown };
/** Turns zod issues into messages a model can act on: path, what was wrong, and the allowed values. */
export function formatIssues(issues: ZIssue[], limit = 8): string {
  const lines = issues.slice(0, limit).map((i) => {
    const path = i.path.map(String).join(".");
    if (i.code === "invalid_value" && Array.isArray(i.values)) return `${path}: ${JSON.stringify((i as { input?: unknown }).input) ?? "value"} is not allowed. Allowed: ${i.values.join(", ")}`;
    if (i.code === "unrecognized_keys" && i.keys) return `${path || "(object)"}: unknown field(s) ${i.keys.map((k) => `"${k}"`).join(", ")}`;
    return `${path}: ${i.message}`;
  });
  return lines.join("; ") + (issues.length > limit ? `; (+${issues.length - limit} more)` : "");
}

function newId(existing: Set<string>) {
  let id = "";
  do id = "s" + Math.random().toString(36).slice(2, 7); while (existing.has(id));
  return id;
}

/** Repair -> strict validate -> fit freeform text to its grid cells. Shared by AI patches and manual JSON edits. */
export function buildValidSlide(raw: unknown, label: string, tokens: DesignTokens, notes: string[] = []): Slide {
  const repaired = repairSlide(raw);
  notes.push(...repaired.notes);
  const parsed = SlideSchema.safeParse(repaired.slide);
  if (!parsed.success) throw new PatchError(`${label}: ${formatIssues(parsed.error.issues as ZIssue[])}`);
  const slide = parsed.data;
  if (slide.layout === "freeform" && slide.blocks) {
    const errors: string[] = [];
    const blocks = fitBlocks(slide.blocks, tokens, slide.density, notes, errors);
    if (errors.length) throw new PatchError(`${label}: ${errors.slice(0, 6).join("; ")}`);
    return { ...slide, blocks };
  }
  return slide;
}

/** Pure function: validates every op and returns the new document + tokens, or throws PatchError. */
export function applyPatch(doc: PresentationDocument, tokens: DesignTokens, ops: PatchOp[]) {
  const slides: Slide[] = structuredClone(doc.slides);
  let title = doc.title;
  let nextTokens: unknown = tokens;
  const ids = () => new Set(slides.map((s) => s.id));
  const indexOf = (id: string) => {
    const i = slides.findIndex((s) => s.id === id);
    if (i < 0) throw new PatchError(`Unknown slide id "${id}"`);
    return i;
  };
  const notes: string[] = [];
  const buildSlide = (raw: unknown, label: string): Slide => buildValidSlide(raw, label, nextTokensForFit(), notes);
  const nextTokensForFit = () => {
    const p = DesignTokensSchema.safeParse(nextTokens);
    return p.success ? p.data : tokens;
  };

  for (const op of ops) {
    switch (op.op) {
      case "set_title": title = op.title; break;
      case "add_slide": {
        const existing = ids();
        const id = op.slide.id && !existing.has(op.slide.id) ? op.slide.id : newId(existing);
        const slide = buildSlide({ ...op.slide, id }, `add_slide ${id}`);
        const at = op.after == null ? slides.length : op.after === "start" ? 0 : indexOf(op.after) + 1;
        slides.splice(at, 0, slide);
        break;
      }
      case "update_slide": {
        const i = indexOf(op.id);
        const merged: Record<string, unknown> = { ...slides[i] };
        for (const [k, v] of Object.entries(op.set)) {
          if (k === "id") continue;
          if (v === null) delete merged[k];
          else merged[k] = v;
        }
        slides[i] = buildSlide(merged, `update_slide ${op.id}`);
        break;
      }
      case "replace_slide": {
        const i = indexOf(op.id);
        slides[i] = buildSlide({ ...op.slide, id: op.id }, `replace_slide ${op.id}`);
        break;
      }
      case "remove_slide": slides.splice(indexOf(op.id), 1); break;
      case "move_slide": {
        const [s] = slides.splice(indexOf(op.id), 1);
        const at = op.after == null ? 0 : indexOf(op.after) + 1;
        slides.splice(at, 0, s);
        break;
      }
      case "set_tokens": {
        // Accept either nested objects or dotted paths: { "colors.accent": "#ff0000" }
        let nested: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(op.set)) {
          const parts = k.split(".");
          let cur = nested;
          parts.forEach((p, idx) => {
            if (idx === parts.length - 1) cur[p] = v;
            else cur = (cur[p] = (cur[p] as Record<string, unknown>) ?? {}) as Record<string, unknown>;
          });
        }
        nextTokens = deepMerge(nextTokens, nested);
        break;
      }
    }
  }
  const tokParsed = DesignTokensSchema.safeParse(nextTokens);
  if (!tokParsed.success) throw new PatchError(`set_tokens: ${formatIssues(tokParsed.error.issues as ZIssue[])}`);
  const docParsed = DocumentSchema.safeParse({ ...doc, title, slides });
  if (!docParsed.success) throw new PatchError(`document: ${formatIssues(docParsed.error.issues as ZIssue[])}`);
  return { document: docParsed.data, tokens: tokParsed.data, notes };
}
