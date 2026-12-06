import type { PresentationDocument, Slide } from "./document";
import type { Block, LeafBlock } from "./freeform";
import type { DesignTokens } from "./tokens";
import { BACKGROUND_IDS, type BackgroundId, type DesignPresets, type DesignUsage } from "./designKnobs";
import { safeUrl } from "./render/util";

/**
 * Applies a design system's optional usage constraints and component presets (tokens.usage / tokens.presets)
 * and measures a deck against them. Every function is a no-op when the design system has neither, so existing
 * design systems keep Vellum's house style byte for byte.
 */

type AnyBlock = Block | LeafBlock;

/** Visually closest alternatives, tried in order when a background is not allowed or over its per-deck limit. */
export const NEAREST_BACKGROUND: Record<BackgroundId, BackgroundId[]> = {
  default: ["surface", "dots", "grid", "gradient", "inverse"],
  surface: ["default", "gradient", "dots", "grid", "inverse"],
  accent: ["inverse", "gradient", "surface", "default"],
  inverse: ["surface", "default", "accent"],
  gradient: ["aurora", "surface", "default"],
  aurora: ["gradient", "surface", "default"],
  dots: ["grid", "default", "surface"],
  grid: ["dots", "default", "surface"],
  image: ["surface", "default", "gradient"],
};

/** What the slide asks for, with the renderer's long-standing rules (image needs a URL; accentSlides fills section/closing). */
export function requestedBackground(s: Slide, t: DesignTokens): { bg: BackgroundId; auto: boolean } {
  if (s.background === "image") return { bg: safeUrl(s.backgroundImage) ? "image" : "default", auto: false };
  if (s.background && s.background !== "default") return { bg: s.background, auto: false };
  if (t.background.accentSlides && (s.layout === "section" || s.layout === "closing")) return { bg: "accent", auto: true };
  return { bg: "default", auto: false };
}

export const allowedBackgrounds = (t: DesignTokens): BackgroundId[] => (t.usage?.backgrounds?.length ? [...t.usage.backgrounds] : [...BACKGROUND_IDS]);

/** The background every slide is rendered with, after the design system's allowlist and per-deck limits. */
export function resolveBackgrounds(doc: PresentationDocument, t: DesignTokens): BackgroundId[] {
  const u = t.usage;
  if (!u?.backgrounds && !u?.backgroundLimits) return doc.slides.map((s) => requestedBackground(s, t).bg);
  const allowedList = allowedBackgrounds(t);
  const allowed = new Set<BackgroundId>(allowedList);
  const limits = u.backgroundLimits ?? {};
  const used: Partial<Record<BackgroundId, number>> = {};
  return doc.slides.map((s) => {
    const { bg, auto } = requestedBackground(s, t);
    const ok = (c: BackgroundId, withLimit: boolean) => allowed.has(c) && (c !== "image" || !!safeUrl(s.backgroundImage))
      && (!withLimit || limits[c] === undefined || (used[c] ?? 0) < limits[c]!);
    const chain: BackgroundId[] = [bg, ...(auto ? ["default" as BackgroundId] : []), ...NEAREST_BACKGROUND[bg], ...allowedList, ...BACKGROUND_IDS];
    const pick = chain.find((c) => ok(c, true)) ?? chain.find((c) => ok(c, false)) ?? "default";
    used[pick] = (used[pick] ?? 0) + 1;
    return pick;
  });
}

const FILL_GROUP: Record<string, "accent" | "inverse" | "chart"> = { accent: "accent", inverse: "inverse", c1: "chart", c2: "chart", c3: "chart", c4: "chart", c5: "chart", c6: "chart" };
/** A card painted fully in its tone color (renderer class `tf`): solid or flat variant with a strong tone. */
export const isSolidFill = (b: AnyBlock) => b.type === "card" && !!b.tone && b.tone in FILL_GROUP && (b.variant === "solid" || b.variant === "flat");
const isFocal = (b: AnyBlock) => b.type === "card" && !!b.tone && (b.tone in FILL_GROUP || b.tone === "soft");

/**
 * Hard constraints, persisted by the patch normalizer and applied again at render time:
 * disallowed / over-limit explicit backgrounds -> nearest allowed; blocked solid card fills -> outlined card in that tone;
 * two_column "filled" (accent first card) -> "cards" when accent fills are blocked.
 */
export function enforceUsage(doc: PresentationDocument, t: DesignTokens): { doc: PresentationDocument; notes: string[] } {
  const u = t.usage;
  if (!u) return { doc, notes: [] };
  const notes: string[] = [];
  const resolved = resolveBackgrounds(doc, t);
  const blocked = new Set(u.blockedCardFills ?? []);
  let changed = false;
  const slides = doc.slides.map((s, i) => {
    let ns: Slide = s;
    const req = requestedBackground(s, t);
    if (s.background && s.background !== "default" && resolved[i] !== req.bg) {
      notes.push(`slide ${i + 1}: background "${s.background}" is limited by the design system; using "${resolved[i]}"`);
      ns = { ...ns, background: resolved[i] };
    }
    if (blocked.has("accent") && s.layout === "two_column" && s.variant === "filled") {
      notes.push(`slide ${i + 1}: accent-filled cards are not allowed by the design system; using variant "cards"`);
      ns = { ...ns, variant: "cards" };
    }
    if (blocked.size && s.blocks?.some((b) => isSolidFill(b) && blocked.has(FILL_GROUP[b.tone!]))) {
      ns = { ...ns, blocks: s.blocks.map((b) => {
        if (!(isSolidFill(b) && blocked.has(FILL_GROUP[b.tone!]))) return b;
        notes.push(`slide ${i + 1}: solid ${b.tone} card fill is not allowed by the design system; using an outlined ${b.tone} card`);
        return { ...b, variant: "outline" };
      }) };
    }
    if (ns !== s) changed = true;
    return ns;
  });
  return changed ? { doc: { ...doc, slides }, notes } : { doc, notes };
}

/** Component presets: defaults for fields the slide leaves out (render time only, never written to the document). */
export function applyPresets(doc: PresentationDocument, t: DesignTokens): PresentationDocument {
  const p = t.presets;
  if (!p) return doc;
  let changed = false;
  const fill = <T extends object>(o: T, k: keyof T, v: unknown) => { if (v !== undefined && (o as Record<string, unknown>)[k as string] === undefined) { (o as Record<string, unknown>)[k as string] = v; return true; } return false; };
  const slides = doc.slides.map((s) => {
    const n = { ...s } as Slide;
    let c = false;
    switch (s.layout) {
      case "stat": c = fill(n, "variant", p.kpi?.variant) || c; c = fill(n, "cards", p.kpi?.cards ?? p.cards?.style) || c; break;
      case "comparison": c = fill(n, "variant", p.comparison?.variant) || c; c = fill(n, "background", p.comparison?.background) || c; break;
      case "timeline": c = fill(n, "variant", p.timeline?.variant) || c; break;
      case "chart": c = fill(n, "variant", p.chart?.variant) || c; break;
      case "two_column": c = fill(n, "variant", p.cards?.columns) || c; c = fill(n, "cards", p.cards?.style) || c; break;
      case "content": c = fill(n, "cards", p.cards?.style) || c; break;
      case "freeform": {
        const blocks = s.blocks?.map((b) => presetBlock(b, p));
        if (blocks && blocks.some((b, i) => b !== s.blocks![i])) { n.blocks = blocks as Block[]; c = true; }
      }
    }
    if (!c) return s;
    changed = true;
    return n;
  });
  return changed ? { ...doc, slides } : doc;
}

function presetBlock<B extends AnyBlock>(b: B, p: DesignPresets): B {
  let n: B = b;
  const set = (k: string, v: unknown) => { if (v === undefined) return; n = { ...n, [k]: v }; };
  if (b.type === "stat" && !b.tone) set("tone", p.kpi?.tone);
  if (b.type === "steps") {
    if (!b.direction) set("direction", p.process?.direction);
    if (p.process?.numbered && b.items?.some((it) => it.icon)) set("items", b.items.map(({ icon: _i, ...it }) => it));
  }
  if (b.type === "diagram" && b.variant === "flow" && !b.direction) set("direction", p.process?.direction);
  if (b.type === "card") {
    if (isFocal(b) && p.callout) { set("variant", p.callout.variant ?? b.variant); set("tone", p.callout.tone ?? b.tone); }
    else if (!b.variant) set("variant", p.cards?.variant);
    const kids = (b as Block).blocks;
    if (kids?.length) {
      const nk = kids.map((k) => presetBlock(k, p));
      if (nk.some((k, i) => k !== kids[i])) set("blocks", nk);
    }
  }
  return n;
}

/** Everything the renderer needs: presets as defaults, then the hard constraints, then the final backgrounds. */
export function applyDesign(doc: PresentationDocument, t: DesignTokens): { doc: PresentationDocument; backgrounds: BackgroundId[] } {
  if (!t.usage && !t.presets) return { doc, backgrounds: doc.slides.map((s) => requestedBackground(s, t).bg) };
  const withPresets = applyPresets(doc, t);
  const enforced = enforceUsage(withPresets, t).doc;
  return { doc: enforced, backgrounds: resolveBackgrounds(enforced, t) };
}

// ------------------------------------------------------------------------------------------------
// Deck consistency checker (deterministic, no AI)
// ------------------------------------------------------------------------------------------------
export type ConsistencyIssue = { code: string; level: "warning" | "info"; slides: number[]; message: string; fix: string };
export type ConsistencyReport = { issues: ConsistencyIssue[]; warnings: number; infos: number; slides: number; constrained: boolean };

const SKIP_REPEAT = new Set(["section", "title", "closing", "freeform"]);
const words = (v: unknown): number => {
  if (typeof v === "string") return v.replace(/[*_#>`]/g, " ").split(/\s+/).filter(Boolean).length;
  if (Array.isArray(v)) return v.reduce((n, x) => n + words(x), 0);
  if (v && typeof v === "object") {
    let n = 0;
    for (const [k, x] of Object.entries(v)) {
      if (["text", "title", "subtitle", "body", "eyebrow", "detail", "label", "value", "verdict", "author", "role", "caption", "points", "bullets", "columns", "items", "stats", "quote", "comparison", "left", "right", "cta", "blocks", "media"].includes(k)) n += words(x);
    }
    return n;
  }
  return 0;
};
export const slideWords = (s: Slide) => words({ ...s, notes: undefined, chart: undefined, blocks: s.blocks?.map((b) => ({ ...b, chart: undefined })) });
const list = (ns: number[]) => (ns.length === 1 ? `Slide ${ns[0]}` : `Slides ${ns.slice(0, -1).join(", ")} and ${ns[ns.length - 1]}`);
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
const label = (s: Slide) => `${s.layout.replace("_", " ")}${s.variant ? ` (${s.variant})` : ""}`;

export function checkDeck(source: PresentationDocument, t: DesignTokens): ConsistencyReport {
  const u: DesignUsage = t.usage ?? {};
  const p: DesignPresets = t.presets ?? {};
  const issues: ConsistencyIssue[] = [];
  const add = (i: ConsistencyIssue) => issues.push(i);
  const { doc, backgrounds } = applyDesign(source, t);
  const n = doc.slides.length;

  // 1. Stored backgrounds the design system does not allow (shown as the nearest allowed one).
  const rawBgs = source.slides.map((s) => requestedBackground(s, t).bg);
  const swapped = source.slides.map((s, i) => (s.background && s.background !== "default" && rawBgs[i] !== backgrounds[i] ? i + 1 : 0)).filter(Boolean);
  if (swapped.length) add({ code: "background-not-allowed", level: "info", slides: swapped, message: `${list(swapped)} ask for backgrounds the design system limits (${[...new Set(swapped.map((k) => rawBgs[k - 1]))].join(", ")}); they are shown as ${[...new Set(swapped.map((k) => backgrounds[k - 1]))].join(", ")}.`, fix: `Use only allowed backgrounds: ${allowedBackgrounds(t).join(", ")}.` });

  // 2. Background variety.
  const counts = new Map<string, number[]>();
  backgrounds.forEach((b, i) => counts.set(b, [...(counts.get(b) ?? []), i + 1]));
  const maxKinds = u.maxBackgroundKinds ?? 4;
  if (counts.size > maxKinds) {
    const ranked = [...counts.entries()].sort((a, b) => b[1].length - a[1].length);
    const rare = ranked.slice(maxKinds).flatMap(([, s]) => s).sort((a, b) => a - b);
    add({ code: "background-variety", level: "warning", slides: rare, message: `${counts.size} different slide backgrounds (${ranked.map(([b, s]) => `${b} ×${s.length}`).join(", ")}); the deck can feel like several themes.`, fix: `Use at most ${maxKinds} backgrounds: keep ${ranked.slice(0, 2).map(([b]) => b).join(" and ")} for most slides and move ${list(rare).toLowerCase()} onto them.` });
  }

  // 3. The same fixed layout + variant on neighbouring slides, or freeform card grids that look the same back to back.
  const cardsOf = (s: Slide) => (s.blocks ?? []).filter((b) => b.type === "card");
  for (let i = 1; i < n; i++) {
    const a = doc.slides[i - 1], b = doc.slides[i];
    if (a.layout === b.layout && a.layout !== "freeform" && a.layout !== "section" && (a.variant ?? "") === (b.variant ?? ""))
      add({ code: "layout-adjacent", level: "warning", slides: [i, i + 1], message: `${list([i, i + 1])} use the same ${label(a)} layout back to back.`, fix: "Change one of them to a different layout or visual (diagram, timeline, statement slide)." });
    else if (a.layout === "freeform" && b.layout === "freeform" && cardsOf(a).length >= 3 && cardsOf(a).length === cardsOf(b).length && (a.arrange ?? "") === (b.arrange ?? ""))
      add({ code: "layout-adjacent", level: "info", slides: [i, i + 1], message: `${list([i, i + 1])} are both ${cardsOf(a).length}-card grids.`, fix: "Turn one into a diagram, a split composition or a single focal statement." });
  }

  // 4. One layout + variant used too often across the deck.
  const groups = new Map<string, number[]>();
  doc.slides.forEach((s, i) => { if (!SKIP_REPEAT.has(s.layout)) groups.set(`${s.layout}:${s.variant ?? ""}`, [...(groups.get(`${s.layout}:${s.variant ?? ""}`) ?? []), i + 1]); });
  for (const [key, ss] of groups) {
    const layout = key.split(":")[0];
    const limit = u.maxLayoutRepeats ?? (layout === "comparison" ? 1 : 2);
    if (ss.length > limit) add({ code: "layout-repeat", level: "warning", slides: ss, message: `${cap(label(doc.slides[ss[0] - 1]))} is used ${ss.length} times (${list(ss).toLowerCase()}); the deck rhythm feels repetitive.`, fix: `Keep it on one slide${limit > 1 ? ` (at most ${limit})` : ""} and show the others as a diagram, timeline, before/after or editorial layout.` });
  }

  // 5. Many equal cards on one slide.
  const maxEqual = u.maxEqualCards ?? 5;
  doc.slides.forEach((s, i) => {
    let biggest = 0;
    if (s.layout === "freeform") {
      // "Equal" = same height and width within one grid column (arranged cards without sizes count as equal).
      const cs = cardsOf(s);
      biggest = Math.max(0, ...cs.map((c) => cs.filter((d) => d.h === c.h && Math.abs((d.w ?? 0) - (c.w ?? 0)) <= 1).length));
    } else if (s.layout === "content" && s.variant === "cards") biggest = s.bullets?.length ?? 0;
    else if (s.layout === "two_column") biggest = s.columns?.length ?? 0;
    if (biggest > maxEqual) add({ code: "equal-cards", level: "warning", slides: [i + 1], message: `Slide ${i + 1} has ${biggest} equal cards; it reads like a catalogue.`, fix: `Group them into ${Math.min(3, Math.ceil(biggest / 2))} themes, or use a list/diagram with one focal element (max ${maxEqual} cards).` });
    else if (biggest >= 4) add({ code: "uniform-grid", level: "info", slides: [i + 1], message: `Slide ${i + 1} is a uniform grid of ${biggest} same-size cards.`, fix: "Vary the sizes (one large focal card) or use numbered pillars with dividers." });
  });

  // 6. Text density.
  const maxWords = u.maxWordsPerSlide ?? 80;
  const dense = doc.slides.map((s, i) => [i + 1, slideWords(s)] as const).filter(([, w]) => w > maxWords);
  if (dense.length) add({ code: "text-density", level: "warning", slides: dense.map(([k]) => k), message: `${list(dense.map(([k]) => k))} ${dense.length === 1 ? "has" : "have"} more than ${maxWords} words (${dense.map(([k, w]) => `${k}: ${w}`).join(", ")}).`, fix: "Tighten the copy and move detail to speaker notes, or split the slide." });

  // 7. Accent fills (solid accent cards, accent backgrounds, filled two_column).
  const maxAccent = u.maxAccentFills ?? 2;
  const perSlide = doc.slides.map((s, i) => (s.blocks ?? []).filter((b) => isSolidFill(b) && b.tone === "accent").length + (backgrounds[i] === "accent" ? 1 : 0) + (s.layout === "two_column" && s.variant === "filled" ? 1 : 0));
  const total = perSlide.reduce((a, b) => a + b, 0);
  const accentSlides = perSlide.map((c, i) => (c ? i + 1 : 0)).filter(Boolean);
  if (total > maxAccent) add({ code: "accent-overuse", level: "warning", slides: accentSlides, message: `${total} accent-color fills across the deck (${list(accentSlides).toLowerCase()}); the accent stops being special.`, fix: `Keep at most ${maxAccent}; use outlined cards, an accent icon or a thin accent rule instead.` });
  perSlide.forEach((c, i) => { if (c >= 2) add({ code: "accent-overuse", level: "warning", slides: [i + 1], message: `Slide ${i + 1} has ${c} accent-filled elements.`, fix: "Fill at most one element per slide with the accent." }); });

  // 8. Component preset item limits.
  const over = (code: string, what: string, max: number | undefined, count: (s: Slide) => number) => {
    if (!max) return;
    const ss = doc.slides.map((s, i) => [i + 1, count(s)] as const).filter(([, c]) => c > max);
    if (ss.length) add({ code, level: "warning", slides: ss.map(([k]) => k), message: `${list(ss.map(([k]) => k))}: more ${what} than the design system preset allows (${max}).`, fix: `Use at most ${max} ${what}; merge or move the rest to notes.` });
  };
  const blocksOf = (s: Slide, type: string) => (s.blocks ?? []).flatMap((b) => [b, ...((b as Block).blocks ?? [])]).filter((b) => b.type === type);
  over("preset-kpi", "KPIs", p.kpi?.maxItems, (s) => (s.layout === "stat" ? s.stats?.length ?? 0 : blocksOf(s, "stat").length));
  over("preset-comparison", "comparison points per side", p.comparison?.maxPoints, (s) => Math.max(s.comparison?.left.points.length ?? 0, s.comparison?.right.points.length ?? 0));
  over("preset-timeline", "timeline steps", p.timeline?.maxItems, (s) => (s.layout === "timeline" ? s.bullets?.length ?? 0 : 0));
  over("preset-process", "process steps", p.process?.maxItems, (s) => Math.max(0, ...blocksOf(s, "steps").map((b) => b.items?.length ?? 0), ...blocksOf(s, "diagram").filter((b) => b.variant === "flow").map((b) => b.items?.length ?? 0)));
  over("preset-chart", "chart series", p.chart?.maxSeries, (s) => Math.max(s.chart?.series.length ?? 0, ...blocksOf(s, "chart").map((b) => b.chart?.series.length ?? 0)));
  over("preset-cards", "cards", p.cards?.maxItems, (s) => (s.layout === "two_column" ? s.columns?.length ?? 0 : cardsOf(s).length));

  issues.sort((a, b) => (a.level === b.level ? (a.slides[0] ?? 0) - (b.slides[0] ?? 0) : a.level === "warning" ? -1 : 1));
  return { issues, warnings: issues.filter((i) => i.level === "warning").length, infos: issues.filter((i) => i.level === "info").length, slides: n, constrained: !!(t.usage || t.presets) };
}

/** Top issues for the model when the user asks to fix them. */
export function consistencyContext(report: ConsistencyReport, max = 8): string {
  if (!report.issues.length) return "";
  const top = report.issues.slice(0, max).map((i) => `- [${i.level}] (slide${i.slides.length === 1 ? "" : "s"} ${i.slides.join(", ")}) ${i.message} Fix: ${i.fix}`).join("\n");
  return `<consistency_report>\nDeterministic design check of the current deck. Fix these with the smallest changes (same slide ids, keep every fact and message), staying within the design system:\n${top}\n</consistency_report>`;
}

// ------------------------------------------------------------------------------------------------
// Design system context for the model
// ------------------------------------------------------------------------------------------------
export type DesignContextInput = { name?: string; version?: number | null; rules?: Record<string, unknown> | null; tokens: DesignTokens };
const clean = (s: unknown, max = 240) => (typeof s === "string" ? s.replace(/<\/?\s*(design_system|consistency_report|system)[^>]*>/gi, "").replace(/\s+/g, " ").trim().slice(0, max) : "");
const LIST_KEYS = [["do", "Do"], ["dont", "Don't"], ["layout", "Layout"], ["typography", "Typography"], ["voice", "Voice"]] as const;

/** Plain-language summary of the hard constraints and presets (also shown to MCP clients in guidelines). */
export function describeUsage(t: DesignTokens): string[] {
  const out: string[] = [];
  const u = t.usage, p = t.presets;
  if (u?.backgrounds) {
    const banned = BACKGROUND_IDS.filter((b) => !u.backgrounds!.includes(b));
    out.push(`Allowed slide backgrounds: ${u.backgrounds.join(", ")}.${banned.length ? ` Never use: ${banned.join(", ")}.` : ""}`);
  }
  if (u?.backgroundLimits && Object.keys(u.backgroundLimits).length) out.push(`Max slides per deck by background: ${Object.entries(u.backgroundLimits).map(([b, n]) => `${b} ${n}`).join(", ")}.`);
  if (u?.blockedCardFills?.length) out.push(`Solid card fills not allowed: ${u.blockedCardFills.join(", ")} (use an outlined card in that color, an icon or an accent rule instead).${u.blockedCardFills.includes("accent") ? " Do not use two_column variant filled." : ""}`);
  const targets = [
    u?.maxAccentFills !== undefined && `at most ${u.maxAccentFills} accent-filled cards/slides per deck`,
    u?.maxEqualCards !== undefined && `at most ${u.maxEqualCards} same-size cards per slide`,
    u?.maxLayoutRepeats !== undefined && `each fixed layout+variant at most ${u.maxLayoutRepeats}x per deck`,
    u?.maxWordsPerSlide !== undefined && `at most ${u.maxWordsPerSlide} words per slide`,
    u?.maxBackgroundKinds !== undefined && `at most ${u.maxBackgroundKinds} different backgrounds per deck`,
  ].filter(Boolean);
  if (targets.length) out.push(`Consistency targets: ${targets.join("; ")}.`);
  if (p) {
    const fmt = (o: Record<string, unknown> | undefined) => Object.entries(o ?? {}).map(([k, v]) => `${k} ${v}`).join(", ");
    for (const [k, v] of Object.entries(p)) if (v && Object.keys(v).length) out.push(`Preset ${k}: ${fmt(v as Record<string, unknown>)}.`);
  }
  return out;
}

export const DESIGN_CONTEXT_MAX_CHARS = 6000;
/** The `<design_system>` message: rules, components, constraints and presets. Empty when the design system says nothing. */
export function designSystemContext(input: DesignContextInput, maxChars = DESIGN_CONTEXT_MAX_CHARS): string {
  const r = input.rules ?? {};
  const sections: { head: string; items: string[] }[] = [];
  for (const [k, head] of LIST_KEYS) {
    const items = Array.isArray(r[k]) ? (r[k] as unknown[]).map((x) => clean(x)).filter(Boolean) : [];
    if (items.length) sections.push({ head, items });
  }
  const comps = Array.isArray(r.components) ? (r.components as { name?: unknown; description?: unknown; usage?: unknown }[]).map((c) => {
    const name = clean(c?.name, 60), desc = clean(c?.description, 300), use = clean(c?.usage, 160);
    return name && desc ? `${name}: ${desc}${use ? ` (usage: ${use})` : ""}` : "";
  }).filter(Boolean) : [];
  if (comps.length) sections.push({ head: "Components (named recipes; build them from the renderer's layouts and blocks)", items: comps });
  const usage = describeUsage(input.tokens);
  if (usage.length) sections.unshift({ head: "Enforced by the renderer (it corrects anything outside these)", items: usage });
  if (!sections.length) return "";
  const attrs = `${input.name ? ` name="${clean(input.name, 80).replace(/"/g, "'")}"` : ""}${input.version ? ` version="${input.version}"` : ""}`;
  const open = `<design_system${attrs}>\nThis deck's design system. Its rules, components, limits and presets OVERRIDE the house-style defaults in the system prompt (background rhythm, accent-filled focal cards, decorative backgrounds, visual variety). Follow them unless the user explicitly asks otherwise for this deck.`;
  const close = "</design_system>";
  let body = "";
  let omitted = 0;
  for (const s of sections) {
    let chunk = `\n${s.head}:`;
    let room = true;
    for (const it of s.items) {
      const line = `\n- ${it}`;
      if (!room || open.length + body.length + chunk.length + line.length + close.length + 60 > maxChars) { room = false; omitted++; continue; }
      chunk += line;
    }
    if (chunk.includes("\n- ")) body += chunk;
  }
  if (omitted) body += `\n(${omitted} more design-system rule${omitted === 1 ? "" : "s"} omitted for length)`;
  return `${open}${body}\n${close}`;
}
