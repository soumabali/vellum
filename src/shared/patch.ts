import { z } from "zod";
import { SlideSchema, SlideShape, DocumentSchema, type PresentationDocument, type Slide } from "./document";
import { repairGeometry, repairSlide, simplifySlide } from "./freeform";
import { arrangeBlocks, balanceBlocks } from "./compose";
import { DesignTokensSchema, deepMerge, type DesignTokens } from "./tokens";
import { enforceUsage } from "./designUsage";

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

export type RejectedOp = { index: number; raw: unknown; message: string };

/** Truncates over-long strings and arrays named by zod "too_big" issues. Returns false when nothing could be repaired. */
export function repairByIssues(root: unknown, issues: ZIssue[], notes: string[]): boolean {
  let changed = false;
  for (const i of issues) {
    if (i.code !== "too_big" || !i.path.length) continue;
    const max = Number((i as { maximum?: unknown }).maximum);
    const origin = (i as { origin?: string }).origin;
    if (!Number.isFinite(max)) continue;
    let parent: any = root; // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const k of i.path.slice(0, -1)) parent = parent?.[k as never];
    const key = i.path[i.path.length - 1] as never;
    const cur = parent?.[key];
    if (origin === "string" && typeof cur === "string") {
      const cut = cur.slice(0, Math.max(1, max - 1));
      const sp = cut.lastIndexOf(" ");
      parent[key] = (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.\-–]+$/, "") + "…";
      notes.push(`${i.path.join(".")}: text shortened to ${max} characters`);
      changed = true;
    } else if (origin === "array" && Array.isArray(cur)) {
      parent[key] = cur.slice(0, max);
      notes.push(`${i.path.join(".")}: kept the first ${max} items`);
      changed = true;
    }
  }
  return changed;
}

/**
 * Parses the model's JSON op by op. Slides are repaired first (aliases, nulls, ranges, over-long text: see repairSlide
 * and repairByIssues), so harmless slips cost nothing. An op that stays structurally invalid is returned in `rejected`
 * instead of failing the whole response: the other ops can still be applied.
 */
export function parseModelResponse(json: unknown): { response: ModelResponse; notes: string[]; rejected: RejectedOp[] } {
  const notes: string[] = [];
  const rejected: RejectedOp[] = [];
  const j = json as { reply?: unknown; ops?: unknown };
  if (!j || typeof j !== "object" || !Array.isArray(j.ops)) throw new PatchError(`response must be {"reply": string, "ops": [...]}`);
  const ops: PatchOp[] = [];
  j.ops.slice(0, 80).forEach((raw, index) => {
    const op = structuredClone(raw) as Record<string, unknown> | null;
    if (op && typeof op === "object") {
      if ((op.op === "add_slide" || op.op === "replace_slide") && op.slide) {
        const r = repairSlide(op.slide);
        notes.push(...r.notes);
        op.slide = r.slide;
      } else if (op.op === "update_slide" && op.set && typeof op.set === "object") {
        const entries = Object.entries(op.set as Record<string, unknown>);
        const removals = Object.fromEntries(entries.filter(([, v]) => v === null));
        const r = repairSlide(Object.fromEntries(entries.filter(([, v]) => v !== null)));
        notes.push(...r.notes);
        op.set = { ...(r.slide as object), ...removals };
      }
    }
    let parsed = PatchOpSchema.safeParse(op);
    for (let k = 0; k < 4 && !parsed.success; k++) {
      if (!repairByIssues(op, parsed.error.issues as ZIssue[], notes)) break;
      parsed = PatchOpSchema.safeParse(op);
    }
    if (parsed.success) ops.push(parsed.data);
    else rejected.push({ index, raw, message: formatIssues(parsed.error.issues as ZIssue[], 4) });
  });
  const reply = typeof j.reply === "string" ? j.reply.slice(0, 2000) : "";
  return { response: { reply, ops }, notes, rejected };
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

/** Repair -> validate structure -> repair geometry (placement, overlaps, fit). Shared by AI patches and manual JSON edits. */
export function buildValidSlide(raw: unknown, label: string, tokens: DesignTokens, notes: string[] = []): Slide {
  const repaired = repairSlide(raw);
  notes.push(...repaired.notes);
  let candidate: unknown = structuredClone(repaired.slide);
  let parsed = SlideSchema.safeParse(candidate);
  for (let k = 0; k < 4 && !parsed.success; k++) {
    if (!repairByIssues(candidate, parsed.error.issues as ZIssue[], notes)) break;
    parsed = SlideSchema.safeParse(candidate);
  }
  if (!parsed.success) throw new PatchError(`${label}: ${formatIssues(parsed.error.issues as ZIssue[])}`);
  const slide = parsed.data;
  if (slide.layout === "freeform" && slide.blocks) {
    const errors: string[] = [];
    const arranged = arrangeBlocks(slide.blocks, slide.arrange, tokens, slide.density, notes);
    let blocks = repairGeometry(arranged, tokens, slide.density, notes, errors);
    if (errors.length) throw new PatchError(`${label}: ${errors.slice(0, 6).join("; ")}`);
    if (!slide.arrange) blocks = balanceBlocks(blocks, notes);
    return { ...slide, blocks };
  }
  return slide;
}

export type PatchFailure = { index: number; op: PatchOp; target?: string; message: string };
export type Fallback = { target: string; how: "simplified" | "kept" | "skipped"; message: string };

/**
 * Pure function: applies every op and returns the new document + tokens.
 * Strict (default): throws PatchError on the first op that cannot be applied.
 * Lenient: an op that cannot be applied is skipped and reported in `failures` (the rest still applies).
 */
export function applyPatch(doc: PresentationDocument, tokens: DesignTokens, ops: PatchOp[], opts: { lenient?: boolean } = {}) {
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

  const failures: PatchFailure[] = [];
  const applied: PatchOp[] = [];
  ops.forEach((op, index) => {
   try {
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
          // usage limits and component presets belong to the design system; the deck writer cannot loosen them.
          if (parts[0] === "usage" || parts[0] === "presets") { notes.push(`set_tokens: ${k} is owned by the design system and was ignored`); continue; }
          let cur = nested;
          parts.forEach((p, idx) => {
            if (idx === parts.length - 1) cur[p] = v;
            else cur = (cur[p] = (cur[p] as Record<string, unknown>) ?? {}) as Record<string, unknown>;
          });
        }
        const merged = deepMerge(nextTokens, nested);
        const check = DesignTokensSchema.safeParse(merged);
        if (!check.success) throw new PatchError(`set_tokens: ${formatIssues(check.error.issues as ZIssue[])}`);
        nextTokens = merged;
        break;
      }
    }
    applied.push(op);
   } catch (e) {
    if (!opts.lenient || !(e instanceof PatchError)) throw e;
    failures.push({ index, op, target: "id" in op ? op.id : op.op === "add_slide" ? op.slide.id : undefined, message: e.message });
   }
  });
  const tokParsed = DesignTokensSchema.safeParse(nextTokens);
  if (!tokParsed.success) throw new PatchError(`set_tokens: ${formatIssues(tokParsed.error.issues as ZIssue[])}`);
  const docParsed = DocumentSchema.safeParse({ ...doc, title, slides });
  if (!docParsed.success) throw new PatchError(`document: ${formatIssues(docParsed.error.issues as ZIssue[])}`);
  // Design-system limits (allowed backgrounds, per-deck limits, blocked card fills) win over what the model sent.
  const enforced = enforceUsage(docParsed.data, tokParsed.data);
  notes.push(...enforced.notes);
  return { document: enforced.doc, tokens: tokParsed.data, notes, failures, applied };
}

/**
 * Last resort for ops that still fail after retries: keep the old slide, or lay the new words out in the closest
 * fixed layout, so one stubborn slide never costs the whole change.
 */
export function applyFallbacks(doc: PresentationDocument, tokens: DesignTokens, failures: PatchFailure[]) {
  const fallbacks: Fallback[] = [];
  const ops: PatchOp[] = [];
  let current = doc;
  for (const f of failures) {
    const op = f.op;
    const target = f.target ?? op.op;
    if (op.op === "replace_slide" || op.op === "add_slide") {
      const simple = simplifySlide(op.slide);
      const notes: string[] = [];
      let slide: Slide | null = null;
      if (simple) {
        try { slide = buildValidSlide({ ...simple, id: op.op === "replace_slide" ? op.id : simple.id }, `fallback ${target}`, tokens, notes); } catch { slide = null; }
      }
      if (slide) {
        const next = op.op === "replace_slide" ? { op: "replace_slide" as const, id: op.id, slide } : { op: "add_slide" as const, after: op.after, slide };
        try {
          current = applyPatch(current, tokens, [next]).document;
          ops.push(next);
          fallbacks.push({ target, how: "simplified", message: `${target}: the freeform design could not be fitted (${f.message}); used a simpler layout with the same words` });
          continue;
        } catch { /* fall through */ }
      }
      fallbacks.push({ target, how: op.op === "replace_slide" ? "kept" : "skipped", message: `${target}: ${op.op === "replace_slide" ? "kept the previous slide" : "slide not added"} (${f.message})` });
      continue;
    }
    fallbacks.push({ target, how: "skipped", message: `${target}: ${op.op} skipped (${f.message})` });
  }
  return { document: current, ops, fallbacks };
}
