import { z } from "zod";
import { BulletSchema, ChartSchema, str } from "./primitives";
import type { DesignTokens } from "./tokens";

/**
 * Freeform layout: a 12 x 8 grid canvas (matches 16:9) of typed, safe blocks. The model never writes
 * HTML/CSS: it places blocks by grid cell and picks sizes/tones from fixed scales that map onto the
 * design-system tokens. Everything here is data (enums, specs); the renderer owns the markup.
 */
export const GRID_COLS = 12;
export const GRID_ROWS = 8;

export const SIZES = ["xs", "s", "m", "l", "xl", "2xl", "3xl", "4xl", "mega"] as const;
/** Exponent on the token type scale, identical to the --fs-* variables in render/css.ts. */
export const SIZE_EXP: Record<(typeof SIZES)[number], number> = { xs: -1.6, s: -1, m: 0, l: 1, xl: 2, "2xl": 3, "3xl": 4, "4xl": 5, mega: 6.4 };
export const TONES = ["default", "muted", "accent", "inverse", "surface", "soft", "c1", "c2", "c3", "c4", "c5", "c6"] as const;
export const ENTERS = ["auto", "rise", "fade", "zoom", "left", "right", "none"] as const;
export const ALIGNS = ["start", "center", "end"] as const;
export const GAPS = ["none", "s", "m", "l"] as const;
export const DIRECTIONS = ["row", "column"] as const;
export const SHAPES = ["blob", "blob2", "blob3", "circle", "ring", "square", "pill", "arc", "line", "glow", "gradient", "dots", "grid", "stripes", "wave"] as const;
export const RATIOS = ["16:9", "4:3", "1:1", "3:4", "fill"] as const;

export const BLOCK_TYPES = ["heading", "text", "list", "stat", "icon", "image", "chart", "quote", "card", "badge", "button", "divider", "spacer", "shape", "steps"] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];

const COMMON = ["type", "col", "row", "w", "h", "align", "valign", "size", "tone", "enter", "order", "grow", "bleed", "layer"] as const;

interface Spec { required: string[]; optional: string[]; variants?: string[]; defaultSize?: (typeof SIZES)[number]; desc: string }
export const BLOCK_SPECS: Record<BlockType, Spec> = {
  heading: { required: ["text"], optional: [], defaultSize: "2xl", desc: "Headline. size sets prominence (xl..mega)." },
  text: { required: ["text"], optional: [], variants: ["body", "lead", "eyebrow", "caption", "label"], defaultSize: "m", desc: "Paragraph or small label. variant: body | lead (muted, larger) | eyebrow (kicker with dot) | caption | label (uppercase)." },
  list: { required: ["items"], optional: ["gap"], variants: ["bullets", "numbered", "check", "icons", "plain"], defaultSize: "m", desc: "items: [{text, detail?, icon?}] (1-8). variant picks the marker; icons uses each item's icon." },
  stat: { required: ["value", "label"], optional: ["detail", "icon", "trend"], defaultSize: "3xl", desc: "Count-up number. value like \"42%\", \"$1.2M\"; size scales the number (tone colours it, default accent); trend: up|down|flat." },
  icon: { required: ["icon"], optional: [], variants: ["plain", "chip", "circle"], defaultSize: "2xl", desc: "One icon from the registry. variant chip/circle puts it on a tinted tile." },
  image: { required: ["asset"], optional: ["alt", "fit", "ratio"], variants: ["rounded", "circle", "square", "arch"], desc: "Image from an uploaded /media/ URL or https URL. fit: cover|contain. ratio only matters inside a card." },
  chart: { required: ["chart"], optional: [], desc: "Same chart spec as the chart layout (bar|hbar|line|area|donut). Needs at least 4 cols x 3 rows." },
  quote: { required: ["text"], optional: ["author", "role"], defaultSize: "xl", desc: "Pull quote with an accent mark; author/role optional." },
  card: { required: ["blocks"], optional: ["direction", "gap", "pad"], variants: ["outline", "solid", "glass", "flat"], desc: "Container holding 1-8 blocks (no nested cards, no placement needed for children). tone is the fill: solid+accent = accent panel, solid+default/inverse = high-contrast panel. flat = invisible group." },
  badge: { required: ["text"], optional: ["icon"], variants: ["soft", "solid", "outline"], defaultSize: "xs", desc: "Small pill/tag." },
  button: { required: ["text"], optional: ["url"], variants: ["solid", "outline"], defaultSize: "m", desc: "Call-to-action pill; url optional (https only)." },
  divider: { required: [], optional: ["direction"], variants: ["line", "dashed", "accent", "thick"], desc: "Rule. direction row = horizontal line, column = vertical line." },
  spacer: { required: [], optional: [], desc: "Empty space (inside a card; size sets the height, grow fills)." },
  shape: { required: ["shape"], optional: ["tone2", "opacity", "rotate"], desc: "Decoration from a fixed set, coloured from tokens (tone, tone2 for gradients). Usually layer back, may bleed to the slide edge." },
  steps: { required: ["items"], optional: ["direction", "gap"], defaultSize: "m", desc: "2-6 step/timeline row with numbered or icon nodes. items: [{label?, text(title), detail?, icon?}]. direction row (default) or column." },
};

const num = (min: number, max: number) => z.number().int().min(min).max(max);
const leafBase = {
  col: num(1, GRID_COLS).optional(),
  row: num(1, GRID_ROWS).optional(),
  w: num(1, GRID_COLS).optional(),
  h: num(1, GRID_ROWS).optional(),
  align: z.enum(ALIGNS).optional(),
  valign: z.enum(ALIGNS).optional(),
  size: z.enum(SIZES).optional(),
  tone: z.enum(TONES).optional(),
  tone2: z.enum(TONES).optional(),
  enter: z.enum(ENTERS).optional(),
  order: num(0, 40).optional(),
  grow: z.boolean().optional(),
  bleed: z.boolean().optional(),
  layer: z.enum(["back", "front"]).optional(),
  text: str(900).optional(),
  items: z.array(BulletSchema).max(8).optional(),
  value: str(24).optional(),
  label: str(120).optional(),
  detail: str(240).optional(),
  icon: str(80).optional(),
  trend: z.enum(["up", "down", "flat"]).optional(),
  author: str(80).optional(),
  role: str(120).optional(),
  asset: str(500).optional(),
  alt: str(200).optional(),
  fit: z.enum(["cover", "contain"]).optional(),
  ratio: z.enum(RATIOS).optional(),
  chart: ChartSchema.optional(),
  url: str(300).optional(),
  variant: str(24).optional(),
  direction: z.enum(DIRECTIONS).optional(),
  gap: z.enum(GAPS).optional(),
  pad: z.enum(GAPS).optional(),
  shape: z.enum(SHAPES).optional(),
  opacity: z.number().min(0.04).max(1).optional(),
  rotate: num(-180, 180).optional(),
};
export const LeafBlockSchema = z.object({ type: z.enum(BLOCK_TYPES.filter((t) => t !== "card") as [BlockType, ...BlockType[]]), ...leafBase }).strict();
export const BlockSchema = z.object({ type: z.enum(BLOCK_TYPES), ...leafBase, blocks: z.array(LeafBlockSchema).max(8).optional() }).strict();
export type Block = z.infer<typeof BlockSchema>;
export type LeafBlock = z.infer<typeof LeafBlockSchema>;
export const MAX_BLOCKS = 28;

// ---------------------------------------------------------------------------------------------
// Repair: forgiving normalisation of what models commonly send (aliases, nulls, floats, ranges).
// Never invents content; anything it cannot map is left for the strict validator to reject.
// ---------------------------------------------------------------------------------------------
const norm = (v: unknown) => String(v).trim().toLowerCase().replace(/[\s-]+/g, "_");

export const LAYOUT_ALIASES: Record<string, string> = {
  two_columns: "two_column", columns: "two_column", three_column: "two_column", three_columns: "two_column", cards: "two_column", features: "two_column", pillars: "two_column",
  bullets: "content", bullet_list: "content", list: "content", text: "content", body: "content", agenda: "content",
  hero: "title", cover: "title", intro: "title", opening: "title",
  divider: "section", chapter: "section",
  image: "image_text", media: "image_text", split: "image_text", image_left: "image_text", image_right: "image_text", picture: "image_text", image_and_text: "image_text",
  quotation: "quote", testimonial: "quote",
  stats: "stat", kpi: "stat", kpis: "stat", metrics: "stat", numbers: "stat", big_number: "stat", big_numbers: "stat", stat_grid: "stat",
  graph: "chart", data: "chart",
  vs: "comparison", versus: "comparison", compare: "comparison", pros_cons: "comparison",
  process: "timeline", steps: "timeline", roadmap: "timeline", flow: "timeline",
  end: "closing", outro: "closing", cta: "closing", thanks: "closing", thank_you: "closing", final: "closing",
  bento: "freeform", canvas: "freeform", grid: "freeform", custom: "freeform", free: "freeform", free_form: "freeform", freestyle: "freeform", infographic: "freeform", dashboard: "freeform", collage: "freeform",
};
const BG_ALIASES: Record<string, string> = { dark: "inverse", light: "default", white: "default", none: "default", plain: "default", color: "accent", colour: "accent", brand: "accent", photo: "image", texture: "dots", glow: "aurora", mesh: "aurora" };
const BLOCK_ALIASES: Record<string, BlockType> = {
  title: "heading", headline: "heading", h1: "heading", h2: "heading", h3: "heading", header: "heading",
  paragraph: "text", body: "text", copy: "text", label: "text", caption: "text", eyebrow: "text", subtitle: "text", lead: "text", note: "text",
  bullets: "list", bullet_list: "list", checklist: "list", ul: "list",
  number: "stat", metric: "stat", kpi: "stat", big_number: "stat", counter: "stat",
  img: "image", picture: "image", photo: "image",
  graph: "chart", plot: "chart",
  blockquote: "quote", testimonial: "quote",
  container: "card", group: "card", panel: "card", tile: "card", box: "card",
  tag: "badge", pill: "badge", chip: "badge",
  cta: "button", link: "button",
  rule: "divider", line: "divider", hr: "divider", separator: "divider",
  space: "spacer", gap: "spacer",
  decoration: "shape", decor: "shape", ornament: "shape", background: "shape", blob: "shape",
  timeline: "steps", process: "steps", step: "steps", stepper: "steps", roadmap: "steps",
};
const ALIGN_ALIASES: Record<string, string> = { left: "start", top: "start", right: "end", bottom: "end", middle: "center", centre: "center", centered: "center" };
const SIZE_ALIASES: Record<string, string> = { small: "s", sm: "s", medium: "m", md: "m", large: "l", lg: "l", h1: "3xl", h2: "2xl", h3: "xl", display: "4xl", huge: "mega", xxl: "2xl", "xx_large": "2xl", "x_large": "xl", "x_small": "xs", tiny: "xs", "2x": "2xl", "3x": "3xl", "4x": "4xl" };
const TONE_ALIASES: Record<string, string> = { primary: "accent", brand: "accent", secondary: "muted", gray: "muted", grey: "muted", dim: "muted", dark: "inverse", contrast: "inverse", light: "surface", neutral: "default", normal: "default", chart1: "c1", chart2: "c2", chart3: "c3", chart4: "c4", chart5: "c5", chart6: "c6", tint: "soft", highlight: "soft" };
const ENTER_ALIASES: Record<string, string> = { slide: "right", slide_left: "left", slide_right: "right", slide_up: "rise", up: "rise", fade_in: "fade", pop: "zoom", scale: "zoom", default: "auto", instant: "none", off: "none" };
const FIELD_ALIASES: Partial<Record<BlockType, Record<string, string>>> = {
  heading: { title: "text", content: "text", heading: "text" },
  text: { content: "text", body: "text", title: "text" },
  list: { bullets: "items", points: "items" },
  steps: { bullets: "items", steps: "items" },
  stat: { number: "value", stat: "value", title: "label", description: "detail" },
  image: { src: "asset", url: "asset", image: "asset", alt_text: "alt" },
  badge: { content: "text", label: "text", title: "text" },
  button: { content: "text", label: "text", title: "text", link: "url", href: "url" },
  quote: { quote: "text", content: "text", name: "author" },
  shape: { kind: "shape", name: "shape", color: "tone", colour: "tone" },
};
const toInt = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));
const mapEnum = (v: unknown, aliases: Record<string, string>) => (typeof v === "string" ? aliases[norm(v)] ?? norm(v) : v);

function repairItems(v: unknown) {
  if (!Array.isArray(v)) return v;
  return v.map((it) => (typeof it === "string" ? { text: it } : it && typeof it === "object" ? Object.fromEntries(Object.entries(it as object).filter(([, x]) => x != null)) : it));
}

function repairBlock(raw: unknown, top: boolean, notes: string[], where: string): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const b: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (v !== null && v !== undefined) b[k] = v;
  if (typeof b.type === "string") {
    const t = norm(b.type);
    const mapped = (BLOCK_TYPES as readonly string[]).includes(t) ? t : BLOCK_ALIASES[t];
    if (mapped && mapped !== b.type) { if (mapped !== t) notes.push(`${where}: block type "${b.type}" -> "${mapped}"`); b.type = mapped; }
    // an alias like "subtitle" implies a variant; keep text styling intent
    if (mapped === "text" && t !== "text" && !b.variant && ["eyebrow", "caption", "label", "lead"].includes(t)) b.variant = t;
    if (mapped === "text" && t === "subtitle" && !b.variant) b.variant = "lead";
    if (mapped === "heading" && ["h1", "h2", "h3"].includes(t) && !b.size) b.size = t === "h1" ? "3xl" : t === "h2" ? "2xl" : "xl";
  }
  const type = b.type as BlockType;
  const fa = FIELD_ALIASES[type];
  if (fa) for (const [from, to] of Object.entries(fa)) if (from in b && !(to in b)) { b[to] = b[from]; delete b[from]; }
  for (const k of ["col", "row", "w", "h", "order", "rotate"]) if (k in b) { const n = toInt(b[k]); if (Number.isFinite(n)) b[k] = Math.round(n); }
  if ("opacity" in b) { const n = typeof b.opacity === "string" ? Number(b.opacity) : (b.opacity as number); if (Number.isFinite(n)) b.opacity = clamp(n > 1 ? n / 100 : n, 0.04, 1); }
  if (typeof b.rotate === "number") b.rotate = clamp(b.rotate, -180, 180);
  if (typeof b.order === "number") b.order = clamp(b.order, 0, 40);
  if (typeof b.col === "number") b.col = clamp(b.col, 1, GRID_COLS);
  if (typeof b.row === "number") b.row = clamp(b.row, 1, GRID_ROWS);
  if (typeof b.w === "number") b.w = clamp(b.w, 1, GRID_COLS);
  if (typeof b.h === "number") b.h = clamp(b.h, 1, GRID_ROWS);
  if (top) {
    const c0 = b.col, w0 = b.w, r0 = b.row, h0 = b.h;
    if (typeof b.col === "number" && typeof b.w === "number" && b.col + b.w - 1 > GRID_COLS) b.w = GRID_COLS - b.col + 1;
    if (typeof b.row === "number" && typeof b.h === "number" && b.row + b.h - 1 > GRID_ROWS) b.h = GRID_ROWS - b.row + 1;
    if (c0 !== b.col || w0 !== b.w || r0 !== b.row || h0 !== b.h) notes.push(`${where}: placement clamped to the ${GRID_COLS}x${GRID_ROWS} grid`);
  } else {
    for (const k of ["col", "row", "w", "h"]) delete b[k]; // children flow inside their card
  }
  for (const k of ["align", "valign"]) if (k in b) b[k] = mapEnum(b[k], ALIGN_ALIASES);
  if ("size" in b) b.size = mapEnum(b.size, SIZE_ALIASES);
  for (const k of ["tone", "tone2"]) if (k in b) b[k] = mapEnum(b[k], TONE_ALIASES);
  if ("enter" in b) b.enter = mapEnum(b.enter, ENTER_ALIASES);
  if ("layer" in b && typeof b.layer === "string") b.layer = norm(b.layer) === "behind" || norm(b.layer) === "background" ? "back" : norm(b.layer) === "top" || norm(b.layer) === "foreground" ? "front" : norm(b.layer);
  for (const k of ["direction", "gap", "pad", "fit", "variant", "shape", "trend"]) if (typeof b[k] === "string") b[k] = norm(b[k]);
  if (b.direction === "horizontal") b.direction = "row";
  if (b.direction === "vertical") b.direction = "column";
  if (b.gap === "small") b.gap = "s"; if (b.gap === "medium") b.gap = "m"; if (b.gap === "large") b.gap = "l";
  if (b.pad === "small") b.pad = "s"; if (b.pad === "medium") b.pad = "m"; if (b.pad === "large") b.pad = "l";
  if ("items" in b) b.items = repairItems(b.items);
  if (typeof b.grow === "string") b.grow = b.grow === "true";
  if (typeof b.bleed === "string") b.bleed = b.bleed === "true";
  if (Array.isArray(b.blocks)) b.blocks = b.blocks.map((c, i) => repairBlock(c, false, notes, `${where}.blocks[${i}]`));
  return b;
}

/** Repairs a raw slide object before validation. Returns a new object plus human-readable notes. */
export function repairSlide(raw: unknown): { slide: unknown; notes: string[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { slide: raw, notes: [] };
  const notes: string[] = [];
  const s: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (v !== null && v !== undefined) s[k] = v;
  const id = typeof s.id === "string" ? s.id : "?";
  if (typeof s.layout === "string") {
    const l = norm(s.layout);
    const mapped = LAYOUT_ALIASES[l] ?? l;
    if (mapped !== s.layout) { if (LAYOUT_ALIASES[l]) notes.push(`slide ${id}: layout "${s.layout}" -> "${mapped}"`); s.layout = mapped; }
  }
  if (Array.isArray(s.blocks) && s.blocks.length && s.layout !== "freeform") { notes.push(`slide ${id}: has blocks, layout set to "freeform"`); s.layout = "freeform"; }
  if (typeof s.background === "string") { const bg = norm(s.background); s.background = BG_ALIASES[bg] ?? bg; }
  for (const k of ["align", "density", "cards", "variant"]) if (typeof s[k] === "string") s[k] = norm(s[k]);
  if (s.align === "centre" || s.align === "centered" || s.align === "middle") s.align = "center";
  if (Array.isArray(s.blocks)) s.blocks = s.blocks.map((b, i) => repairBlock(b, true, notes, `blocks[${i}]`));
  return { slide: s, notes };
}

// ---------------------------------------------------------------------------------------------
// Structural checks that need the block's type (run inside SlideSchema.superRefine).
// ---------------------------------------------------------------------------------------------
type Issue = { path: (string | number)[]; message: string };
const allowedFields = (t: BlockType, card = false) => [...COMMON, ...BLOCK_SPECS[t].required, ...BLOCK_SPECS[t].optional, ...(BLOCK_SPECS[t].variants ? ["variant"] : []), ...(card ? ["blocks"] : [])];

export function checkBlock(b: Block | LeafBlock, top: boolean, path: (string | number)[], out: Issue[]) {
  const t = b.type as BlockType;
  const spec = BLOCK_SPECS[t];
  const allowed = new Set(allowedFields(t));
  const bag = b as Record<string, unknown>;
  for (const k of Object.keys(bag)) {
    if (k === "blocks" && t === "card") continue;
    if (bag[k] === undefined) continue;
    if (!allowed.has(k)) out.push({ path: [...path, k], message: `field "${k}" is not used by "${t}" blocks. ${t} fields: ${[...spec.required, ...spec.optional, ...(spec.variants ? ["variant"] : [])].join(", ") || "(none)"} + common placement/style fields` });
  }
  for (const k of spec.required) {
    const v = bag[k];
    if (v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) out.push({ path: [...path, k], message: `"${t}" blocks require "${k}"` });
  }
  if (spec.variants && bag.variant !== undefined && !spec.variants.includes(String(bag.variant))) out.push({ path: [...path, "variant"], message: `variant "${bag.variant}" is not valid for "${t}". Allowed: ${spec.variants.join(", ")}` });
  if (!spec.variants && bag.variant !== undefined) out.push({ path: [...path, "variant"], message: `"${t}" blocks have no variants` });
  if (t === "steps" && Array.isArray(bag.items) && (bag.items.length < 2 || bag.items.length > 6)) out.push({ path: [...path, "items"], message: `"steps" needs 2-6 items (got ${bag.items.length})` });
  if (top) {
    for (const k of ["col", "row", "w", "h"] as const) if (bag[k] === undefined) out.push({ path: [...path, k], message: `top-level blocks need col, row, w and h (grid is ${GRID_COLS} columns x ${GRID_ROWS} rows)` });
    const { col, row, w, h } = bag as Record<string, number | undefined>;
    if (col && w && col + w - 1 > GRID_COLS) out.push({ path: [...path, "w"], message: `col ${col} + w ${w} runs past column ${GRID_COLS}` });
    if (row && h && row + h - 1 > GRID_ROWS) out.push({ path: [...path, "h"], message: `row ${row} + h ${h} runs past row ${GRID_ROWS}` });
  }
  if (t === "card" && Array.isArray(bag.blocks)) (bag.blocks as LeafBlock[]).forEach((c, i) => checkBlock(c, false, [...path, "blocks", i], out));
}

const SURFACE_TYPES = new Set<BlockType>(["card", "image", "shape", "divider", "spacer"]);
export function checkBlocks(blocks: Block[], path: (string | number)[], out: Issue[]) {
  if (blocks.length > MAX_BLOCKS) out.push({ path, message: `at most ${MAX_BLOCKS} top-level blocks per slide (got ${blocks.length}); group related blocks in a card` });
  blocks.forEach((b, i) => checkBlock(b, true, [...path, i], out));
  // text-like blocks must not sit on top of each other (surfaces such as cards, images and shapes may be overlaid)
  for (let i = 0; i < blocks.length; i++) for (let j = i + 1; j < blocks.length; j++) {
    const a = blocks[i], c = blocks[j];
    if (SURFACE_TYPES.has(a.type as BlockType) || SURFACE_TYPES.has(c.type as BlockType)) continue;
    if (![a.col, a.row, a.w, a.h, c.col, c.row, c.w, c.h].every((n) => typeof n === "number")) continue;
    const ox = a.col! < c.col! + c.w! && c.col! < a.col! + a.w!, oy = a.row! < c.row! + c.h! && c.row! < a.row! + a.h!;
    if (ox && oy) out.push({ path: [...path, j], message: `"${c.type}" (cols ${c.col}-${c.col! + c.w! - 1}, rows ${c.row}-${c.row! + c.h! - 1}) overlaps "${a.type}" at blocks[${i}] (cols ${a.col}-${a.col! + a.w! - 1}, rows ${a.row}-${a.row! + a.h! - 1}). Move or resize one; only cards, images and shapes may be overlaid` });
  }
}

// ---------------------------------------------------------------------------------------------
// Fit estimation: the model cannot see the render, so catch text that clearly cannot fit its area.
// ---------------------------------------------------------------------------------------------
const PAD_PX = { none: 0, s: 20, m: 32, l: 48 } as const;
const GAP_PX = { none: 0, s: 12, m: 22, l: 36 } as const;
const plainText = (s: unknown) => String(s ?? "").replace(/\*\*?(.+?)\*\*?/g, "$1");
const sizeIndex = (s: string) => (SIZES as readonly string[]).indexOf(s);

export function gridMetrics(t: DesignTokens, density?: string) {
  const dens = density === "compact" ? 0.78 : density === "airy" ? 1.2 : 1;
  const m = t.layout.margin * dens;
  const gap = Math.round(24 * ({ compact: 0.8, comfortable: 1, airy: 1.25 }[t.layout.density]) * dens);
  const W = 1920 - 2 * m, H = 1080 - 2 * m;
  return { m, gap, colW: (W - (GRID_COLS - 1) * gap) / GRID_COLS, rowH: (H - (GRID_ROWS - 1) * gap) / GRID_ROWS };
}
export const fsPx = (t: DesignTokens, size: (typeof SIZES)[number]) => t.typography.baseSize * t.typography.scale ** SIZE_EXP[size];

function lines(text: string, width: number, px: number, cw: number) {
  if (width <= 0) return 99;
  return plainText(text).split("\n").reduce((n, para) => n + Math.max(1, Math.ceil((para.length * px * cw) / width)), 0);
}

/** Estimated rendered height (px) of a leaf at a given content width. */
export function estimateHeight(b: Block | LeafBlock, width: number, t: DesignTokens): number {
  const type = b.type as BlockType;
  const size = (b.size ?? BLOCK_SPECS[type].defaultSize ?? "m") as (typeof SIZES)[number];
  const px = fsPx(t, size);
  const upper = t.typography.headingCase === "uppercase" ? 1.3 : 1;
  switch (type) {
    case "heading": return lines(b.text ?? "", width, px, 0.5 * upper) * px * 1.08;
    case "text": {
      const v = b.variant ?? "body";
      const tpx = v === "lead" ? fsPx(t, b.size ?? "l") : v === "eyebrow" || v === "caption" ? fsPx(t, b.size ?? "xs") : v === "label" ? fsPx(t, b.size ?? "s") : px;
      return lines(b.text ?? "", width, tpx, v === "label" || v === "eyebrow" ? 0.66 : 0.53) * tpx * (v === "lead" ? 1.38 : 1.4);
    }
    case "list": {
      const gap = GAP_PX[b.gap ?? "m"];
      return (b.items ?? []).reduce((s, it) => s + lines(it.text, width - px * 1.9, px, 0.53) * px * 1.3 + (it.detail ? lines(it.detail, width - px * 1.9, px * 0.82, 0.53) * px * 0.82 * 1.4 + 6 : 0) + gap, 0);
    }
    case "stat": return px * 1.02 + 18 + lines(b.label ?? "", width, px >= fsPx(t, "2xl") ? fsPx(t, "m") : fsPx(t, "s"), 0.53) * fsPx(t, "m") * 1.25 + (b.detail ? lines(b.detail, width, fsPx(t, "s"), 0.53) * fsPx(t, "s") * 1.4 + 8 : 0);
    case "quote": return lines(b.text ?? "", width - px * 0.2, px, 0.5 * upper) * px * 1.2 + (b.author ? fsPx(t, "m") * 2.4 : 0);
    case "steps": {
      const items = b.items ?? [];
      if ((b.direction ?? "row") === "column") return items.reduce((s, it) => s + 24 + lines(it.text, width - 90, px * 1.1, 0.5) * px * 1.1 * 1.15 + (it.detail ? lines(it.detail, width - 90, fsPx(t, "s"), 0.53) * fsPx(t, "s") * 1.4 : 0) + GAP_PX[b.gap ?? "m"], 0);
      const colW = width / Math.max(1, items.length) - 24;
      return 96 + Math.max(...items.map((it) => lines(it.text, colW, px * 1.1, 0.5) * px * 1.1 * 1.15 + (it.detail ? lines(it.detail, colW, fsPx(t, "s"), 0.53) * fsPx(t, "s") * 1.4 + 10 : 0)), 0);
    }
    case "badge": return px * 2.4;
    case "button": return px * 3;
    case "icon": return px * (b.variant === "plain" || !b.variant ? 1.7 : 2.1);
    case "divider": return 8;
    case "card": {
      const pad = PAD_PX[b.pad ?? "m"], gap = GAP_PX[b.gap ?? "m"];
      const kids = ((b as Block).blocks ?? []) as LeafBlock[];
      if (!kids.length) return pad * 2;
      const inner = width - 2 * pad;
      if ((b.direction ?? "column") === "row") {
        const w = (inner - gap * (kids.length - 1)) / kids.length;
        return Math.max(...kids.map((k) => estimateHeight(k, k.type === "icon" || k.type === "badge" ? Math.min(w, 200) : w, t))) + 2 * pad;
      }
      return kids.reduce((s, k) => s + estimateHeight(k, inner, t), 0) + gap * (kids.length - 1) + 2 * pad;
    }
    default: return 0;
  }
}

/** Minimum width (px) a stat's number needs; it never wraps. */
const statWidth = (b: Block | LeafBlock, t: DesignTokens) => (b.value?.length ?? 0) * fsPx(t, (b.size ?? "3xl") as (typeof SIZES)[number]) * 0.6;

/** Auto-shrinks text size where text clearly overflows its area; returns errors for what cannot be saved. */
export function fitBlocks(blocks: Block[], t: DesignTokens, density: string | undefined, notes: string[], errors: string[]): Block[] {
  const g = gridMetrics(t, density);
  const out = structuredClone(blocks);
  out.forEach((b, i) => {
    if (typeof b.col !== "number" || typeof b.row !== "number" || typeof b.w !== "number" || typeof b.h !== "number") return;
    const width = b.w * g.colW + (b.w - 1) * g.gap, height = b.h * g.rowH + (b.h - 1) * g.gap;
    const adjustable = ["heading", "text", "list", "stat", "quote", "icon", "steps"].includes(b.type);
    const need = () => estimateHeight(b, width, t);
    const wide = () => (b.type === "stat" ? statWidth(b, t) > width : false);
    let guard = 0;
    while (adjustable && (need() > height * 1.04 || wide()) && guard++ < 3) {
      const cur = sizeIndex(b.size ?? BLOCK_SPECS[b.type as BlockType].defaultSize ?? "m");
      if (cur <= 0 || (b.type === "text" && cur <= sizeIndex("s")) || (b.type === "heading" && cur <= sizeIndex("l"))) break;
      const prev = b.size ?? BLOCK_SPECS[b.type as BlockType].defaultSize;
      b.size = SIZES[cur - 1];
      if (guard === 1) notes.push(`blocks[${i}] ${b.type}: size ${prev} -> ${b.size} to fit ${b.w}x${b.h} cells`);
    }
    const final = need();
    if ((final > height * 1.3 || wide()) && !["chart", "image", "shape", "divider", "spacer"].includes(b.type)) {
      const label = b.text ?? b.value ?? b.label ?? b.items?.[0]?.text ?? b.blocks?.map((k) => k.text ?? k.value).find(Boolean) ?? "";
      errors.push(`blocks[${i}] ${b.type}${label ? ` "${plainText(label).slice(0, 40)}${plainText(label).length > 40 ? "..." : ""}"` : ""} cannot fit its ${b.w} col x ${b.h} row area at size ${b.size ?? BLOCK_SPECS[b.type as BlockType].defaultSize ?? "m"} (needs about ${Math.ceil(final / g.rowH)} rows, has ${b.h}${wide() ? "; the number is wider than the cell" : ""}). Shorten the text, give it more cols/rows, or use a smaller size`);
    }
  });
  return out;
}

/** One-line description of a freeform slide for the deck outline. */
export function blockSummary(blocks: Block[] | undefined): string {
  if (!blocks?.length) return "(no blocks)";
  const head = blocks.find((b) => b.type === "heading")?.text ?? blocks.find((b) => b.text)?.text ?? "";
  const kinds = new Map<string, number>();
  for (const b of blocks) if (b.type !== "shape" && b.type !== "spacer" && b.type !== "divider") kinds.set(b.type, (kinds.get(b.type) ?? 0) + 1);
  return `${plainText(head)} [${[...kinds].map(([k, n]) => (n > 1 ? `${k}x${n}` : k)).join(", ")}]`;
}

/** Compact, deterministic description of the block system for the model's stable prefix. */
export function freeformGuide(): string {
  const f = (t: BlockType) => {
    const s = BLOCK_SPECS[t];
    const fields = [...s.required.map((x) => `${x}*`), ...s.optional].join(", ");
    return `- ${t}${fields ? ` {${fields}}` : ""}${s.variants ? ` variant: ${s.variants.join("|")}` : ""}${s.defaultSize ? ` (default size ${s.defaultSize})` : ""}. ${s.desc}`;
  };
  return `Canvas: ${GRID_COLS} columns x ${GRID_ROWS} rows (16:9). At default margins one column is about 119px wide and one row about 86px tall; a full-width title row is cols 1-12.
Slide: {id, layout:"freeform", blocks: Block[] (max ${MAX_BLOCKS}), background?, density?, notes?}. The slide needs no title/eyebrow fields: write them as heading/text blocks. Put a short descriptive heading in the first block so the outline reads well.
Every top-level block needs placement: col (1-${GRID_COLS}), row (1-${GRID_ROWS}), w (1-${GRID_COLS}), h (1-${GRID_ROWS}); col+w-1 <= ${GRID_COLS} and row+h-1 <= ${GRID_ROWS}. Blocks inside a card flow in order and take no placement.
Common optional fields: align start|center|end (horizontal), valign start|center|end (vertical), size ${SIZES.join("|")} (type scale from the design tokens, not px), tone ${TONES.join("|")}, enter ${ENTERS.join("|")} (entrance; auto follows the deck's motion preset), order 0-40 (entrance stagger; default = block order), grow (inside a card row/column, fill remaining space), bleed (extend to the slide edge on the sides where the block touches the grid edge), layer back|front (shapes sit back by default).
tone: text blocks use it as text colour (accent, muted, c1..c6 = chart palette). Cards, badges, buttons and shapes use it as fill (accent, inverse = contrasting panel, surface, soft = accent tint, c1..c6).
Inline marks inside text: *accent word*, **bold**, line break with \\n. Nothing else (no HTML, no markdown links).
Block types:
${BLOCK_TYPES.map((t) => f(t)).join("\n")}
shape kinds: ${SHAPES.join(", ")}. Shapes are decorations placed on the same grid and may overlap anything; text blocks must not overlap each other (cards, images and shapes can be overlaid).
Slide backgrounds for any layout: default|surface|accent|inverse|gradient|aurora|dots|grid|image (image needs backgroundImage). density compact|comfortable|airy tightens or loosens margins and gaps.`;
}
