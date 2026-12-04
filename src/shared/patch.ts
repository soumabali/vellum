import { z } from "zod";
import { SlideSchema, DocumentSchema, LAYOUT_IDS, type PresentationDocument, type Slide } from "./document";
import { DesignTokensSchema, deepMerge, type DesignTokens } from "./tokens";

/**
 * What the model returns. It never writes HTML: it emits operations on the JSON document
 * (and optional tweaks to this presentation's copy of the design tokens).
 */
const SlideInput = SlideSchema.extend({ id: z.string().max(40).optional() });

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

function newId(existing: Set<string>) {
  let id = "";
  do id = "s" + Math.random().toString(36).slice(2, 7); while (existing.has(id));
  return id;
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
  const checkLayout = (s: { layout: string }) => {
    if (!LAYOUT_IDS.includes(s.layout)) throw new PatchError(`Unknown layout "${s.layout}". Use one of: ${LAYOUT_IDS.join(", ")}`);
  };

  for (const op of ops) {
    switch (op.op) {
      case "set_title": title = op.title; break;
      case "add_slide": {
        const existing = ids();
        const id = op.slide.id && !existing.has(op.slide.id) ? op.slide.id : newId(existing);
        const slide = SlideSchema.parse({ ...op.slide, id });
        checkLayout(slide);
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
        const parsed = SlideSchema.safeParse(merged);
        if (!parsed.success) throw new PatchError(`update_slide ${op.id}: ${parsed.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ")}`);
        checkLayout(parsed.data);
        slides[i] = parsed.data;
        break;
      }
      case "replace_slide": {
        const i = indexOf(op.id);
        const slide = SlideSchema.parse({ ...op.slide, id: op.id });
        checkLayout(slide);
        slides[i] = slide;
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
  if (!tokParsed.success) throw new PatchError(`set_tokens: ${tokParsed.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ")}`);
  const document = DocumentSchema.parse({ ...doc, title, slides });
  return { document, tokens: tokParsed.data };
}
