import { z } from "zod";
import { BulletSchema, ChartSchema, str } from "./primitives";
import type { DesignTokens } from "./tokens";
import layoutsRegistry from "./registry/layouts.json";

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

export const BLOCK_TYPES = ["heading", "text", "list", "stat", "icon", "image", "chart", "quote", "card", "badge", "button", "divider", "spacer", "shape", "steps", "meter", "diagram"] as const;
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
  meter: { required: [], optional: ["value", "label", "detail", "icon", "items"], variants: ["ring", "bar", "gauge", "pictogram", "bars"], defaultSize: "3xl", desc: "Quantity visual (SVG). value \"72%\" or \"7/10\". ring (donut, big number inside), gauge (half dial), bar (one progress bar, label+value), bars (items [{text, detail:\"72%\"}] compared as horizontal bars), pictogram (7/10 -> 10 icons, 7 filled; icon = registry icon like \"user\"). size = number size. Fills its area: give ring/gauge/pictogram at least 3 cols x 3 rows." },
  diagram: { required: ["items"], optional: ["label", "detail", "direction"], variants: ["flow", "beforeafter", "funnel", "pyramid", "cycle", "hub", "pressure", "venn", "matrix"], defaultSize: "m", desc: "Concept diagram (SVG/HTML), items [{text, detail?, icon?, label?}] (2-8). flow = boxes joined by arrows (direction row|column); beforeafter = 2 panels with a big arrow (item.label overrides Before/After); funnel = narrowing layers (item.label = the figure, top first); pyramid = layers top to base; cycle = loop of 3-6 nodes; hub = centre label with spokes; pressure = items pushing on the centre label (use for forces/threats); venn = 2-3 overlapping circles (label = overlap); matrix = 2x2 (items TL,TR,BL,BR; label = x axis, detail = y axis). Fills its area: give at least 6 cols x 3 rows (cycle/hub/pressure/venn/matrix 5+ rows)." },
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
  progress: "meter", gauge: "meter", ring: "meter", progressbar: "meter", progress_bar: "meter", pictogram: "meter", meter_bars: "meter",
  infographic: "diagram", funnel: "diagram", pyramid: "diagram", venn: "diagram", matrix: "diagram", cycle: "diagram", flow: "diagram", flowchart: "diagram", hub: "diagram", before_after: "diagram", beforeafter: "diagram", pressure: "diagram", loop: "diagram", quadrant: "diagram",
};
/** An alias that names a variant (e.g. "funnel") also selects it. */
const ALIAS_VARIANT: Record<string, string> = { gauge: "gauge", ring: "ring", progress: "bar", progressbar: "bar", progress_bar: "bar", pictogram: "pictogram", meter_bars: "bars", funnel: "funnel", pyramid: "pyramid", venn: "venn", matrix: "matrix", quadrant: "matrix", cycle: "cycle", loop: "cycle", flow: "flow", flowchart: "flow", hub: "hub", before_after: "beforeafter", beforeafter: "beforeafter", pressure: "pressure" };
const ALIGN_ALIASES: Record<string, string> = { left: "start", top: "start", right: "end", bottom: "end", middle: "center", centre: "center", centered: "center" };
const SIZE_ALIASES: Record<string, string> = { small: "s", sm: "s", medium: "m", md: "m", large: "l", lg: "l", h1: "3xl", h2: "2xl", h3: "xl", display: "4xl", huge: "mega", xxl: "2xl", "xx_large": "2xl", "x_large": "xl", "x_small": "xs", tiny: "xs", "2x": "2xl", "3x": "3xl", "4x": "4xl" };
const TONE_ALIASES: Record<string, string> = { primary: "accent", brand: "accent", secondary: "muted", gray: "muted", grey: "muted", dim: "muted", dark: "inverse", contrast: "inverse", light: "surface", neutral: "default", normal: "default", chart1: "c1", chart2: "c2", chart3: "c3", chart4: "c4", chart5: "c5", chart6: "c6", tint: "soft", highlight: "soft" };
const ENTER_ALIASES: Record<string, string> = { slide: "right", slide_left: "left", slide_right: "right", slide_up: "rise", up: "rise", fade_in: "fade", pop: "zoom", scale: "zoom", default: "auto", instant: "none", off: "none" };
const FIELD_ALIASES: Partial<Record<BlockType, Record<string, string>>> = {
  heading: { title: "text", content: "text", heading: "text" },
  text: { content: "text", body: "text", title: "text" },
  list: { bullets: "items", points: "items" },
  steps: { bullets: "items", steps: "items" },
  meter: { percent: "value", percentage: "value", number: "value", title: "label", description: "detail", bars: "items", points: "items" },
  diagram: { steps: "items", nodes: "items", layers: "items", stages: "items", bullets: "items", points: "items", title: "label", x_axis: "label", y_axis: "detail" },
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

function repairBlock(raw: unknown, top: boolean, notes: string[], where: string): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) { notes.push(`${where}: not a block object, removed`); return null; }
  const b: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (v !== null && v !== undefined) b[k] = v;
  if (typeof b.type === "string") {
    const t = norm(b.type);
    const mapped = (BLOCK_TYPES as readonly string[]).includes(t) ? t : BLOCK_ALIASES[t];
    if (mapped && mapped !== b.type) { if (mapped !== t) notes.push(`${where}: block type "${b.type}" -> "${mapped}"`); b.type = mapped; }
    // an alias like "subtitle" implies a variant; keep text styling intent
    if (mapped === "text" && t !== "text" && !b.variant && ["eyebrow", "caption", "label", "lead"].includes(t)) b.variant = t;
    if (mapped === "text" && t === "subtitle" && !b.variant) b.variant = "lead";
    if ((mapped === "meter" || mapped === "diagram") && t !== mapped && !b.variant && ALIAS_VARIANT[t]) b.variant = ALIAS_VARIANT[t];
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
  if (Array.isArray(b.blocks)) {
    const kids = b.blocks.map((c, i) => repairBlock(c, false, notes, `${where}.blocks[${i}]`)).filter((c) => c !== null) as Record<string, unknown>[];
    // a card inside a card is flattened into its parent
    b.blocks = kids.flatMap((c) => { if (c.type === "card") { notes.push(`${where}: nested card flattened`); return Array.isArray(c.blocks) ? (c.blocks as Record<string, unknown>[]) : []; } return [c]; }).slice(0, 8);
  }
  return sanitizeBlock(b, notes, where);
}

const ENUM_FIELDS: Record<string, readonly string[]> = { size: SIZES, tone: TONES, tone2: TONES, enter: ENTERS, align: ALIGNS, valign: ALIGNS, layer: ["back", "front"], gap: GAPS, pad: GAPS, direction: DIRECTIONS, fit: ["cover", "contain"], ratio: RATIOS, trend: ["up", "down", "flat"], shape: SHAPES };
const STRING_FIELDS = ["text", "label", "detail", "value", "author", "role", "alt", "url", "asset", "icon"];

/** Drops what a block cannot use (unknown fields, invalid enum values, missing content) instead of rejecting the slide. Returns null when the block has nothing to show. */
function sanitizeBlock(b: Record<string, unknown>, notes: string[], where: string): Record<string, unknown> | null {
  if (!(BLOCK_TYPES as readonly string[]).includes(b.type as string)) return b; // unknown type: structural, reported by the validator
  const type = b.type as BlockType;
  const spec = BLOCK_SPECS[type];
  for (const k of STRING_FIELDS) if (typeof b[k] === "number") b[k] = String(b[k]);
  for (const [k, vals] of Object.entries(ENUM_FIELDS)) if (k in b && !vals.includes(b[k] as string)) { notes.push(`${where}: ${k} "${String(b[k])}" is not valid, ignored`); delete b[k]; }
  if (b.variant !== undefined && !(spec.variants ?? []).includes(String(b.variant))) { notes.push(`${where}: variant "${String(b.variant)}" is not valid for ${type}, ignored`); delete b.variant; }
  const allowed = new Set(allowedFields(type, type === "card"));
  for (const k of Object.keys(b)) if (!allowed.has(k)) { notes.push(`${where}: field "${k}" is not used by ${type} blocks, ignored`); delete b[k]; }
  if (Array.isArray(b.items)) b.items = (b.items as unknown[]).slice(0, type === "steps" ? 6 : 8);
  if (type === "shape" && !b.shape) b.shape = "blob";
  for (const k of spec.required) {
    const v = b[k];
    if (v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) { notes.push(`${where}: ${type} block without "${k}" removed`); return null; }
  }
  if (type === "meter" && b.value === undefined && !(Array.isArray(b.items) && b.items.length)) { notes.push(`${where}: meter block without value or items removed`); return null; }
  if (type === "diagram" && Array.isArray(b.items) && b.items.length < 2) { notes.push(`${where}: diagram needs 2+ items, removed`); return null; }
  if (type === "steps" && Array.isArray(b.items) && b.items.length < 2) { notes.push(`${where}: steps block needs 2+ items, removed`); return null; }
  return b;
}

/** Keeps a block's grid coordinates integral and inside the 12x8 grid. */
function clampPlacement(b: Record<string, unknown> | null, notes: string[], where: string) {
  if (!b) return b;
  const lim: Record<string, number> = { col: GRID_COLS, row: GRID_ROWS, w: GRID_COLS, h: GRID_ROWS };
  for (const [k, max] of Object.entries(lim)) {
    if (b[k] === undefined) continue;
    const n = Number(b[k]);
    if (!Number.isFinite(n)) { delete b[k]; continue; }
    b[k] = clamp(Math.round(n), 1, max);
  }
  if (typeof b.col === "number" && typeof b.w === "number" && b.col + b.w - 1 > GRID_COLS) { b.w = GRID_COLS - b.col + 1; notes.push(`${where}: width trimmed to the grid`); }
  if (typeof b.row === "number" && typeof b.h === "number" && b.row + b.h - 1 > GRID_ROWS) { b.h = GRID_ROWS - b.row + 1; notes.push(`${where}: height trimmed to the grid`); }
  return b;
}

const LAYOUT_LIST = layoutsRegistry.map((l) => l.id);
const LAYOUT_VARIANT_MAP: Record<string, string[]> = Object.fromEntries(layoutsRegistry.map((l) => [l.id, (l as { variants?: string[] }).variants ?? []]));
const SLIDE_ENUMS: Record<string, readonly string[]> = { background: ["default", "surface", "accent", "inverse", "gradient", "aurora", "dots", "grid", "image"], align: ["left", "center"], density: ["compact", "comfortable", "airy"], cards: ["outline", "solid", "soft", "flat"], arrange: ["hero", "split", "cards", "bento"] };
/** Best-effort mapping of an unknown layout id to the closest real one. */
function guessLayout(l: string): string {
  const rules: [RegExp, string][] = [[/free|bento|grid|canvas|custom|collage|dashboard|infograph/, "freeform"], [/column|pillar|feature|card/, "two_column"], [/compar|versus|vs|pros|cons|before|after/, "comparison"], [/time|step|road|process|flow|journey|milestone/, "timeline"], [/stat|number|metric|kpi|figure/, "stat"], [/chart|graph|plot|data/, "chart"], [/quote|testimon/, "quote"], [/image|photo|picture|media|visual/, "image_text"], [/title|cover|hero|intro|opening|welcome/, "title"], [/section|divider|chapter|break/, "section"], [/clos|end|thank|cta|contact|outro|final/, "closing"]];
  for (const [re, id] of rules) if (re.test(l)) return id;
  return "content";
}

/** Repairs a raw slide object before validation. Returns a new object plus human-readable notes. */
export function repairSlide(raw: unknown): { slide: Record<string, unknown>; notes: string[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { slide: raw as Record<string, unknown>, notes: [] };
  const notes: string[] = [];
  const s: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (v !== null && v !== undefined) s[k] = v;
  const id = typeof s.id === "string" ? s.id : "?";
  if (typeof s.layout === "string") {
    const l = norm(s.layout);
    let mapped = LAYOUT_ALIASES[l] ?? l;
    if (!LAYOUT_LIST.includes(mapped)) mapped = guessLayout(l);
    if (mapped === "freeform" && !Array.isArray(s.blocks)) mapped = "content";
    if (mapped !== s.layout) { notes.push(`slide ${id}: layout "${s.layout}" -> "${mapped}"`); s.layout = mapped; }
  }
  if (Array.isArray(s.blocks) && s.blocks.length && s.layout !== "freeform") { notes.push(`slide ${id}: has blocks, layout set to "freeform"`); s.layout = "freeform"; }
  if (typeof s.background === "string") { const bg = norm(s.background); s.background = BG_ALIASES[bg] ?? bg; }
  for (const k of ["align", "density", "cards", "variant"]) if (typeof s[k] === "string") s[k] = norm(s[k]);
  if (s.align === "centre" || s.align === "centered" || s.align === "middle") s.align = "center";
  if (Array.isArray(s.blocks)) s.blocks = s.blocks.map((b, i) => clampPlacement(repairBlock(b, true, notes, `blocks[${i}]`), notes, `blocks[${i}]`)).filter((b) => b !== null).slice(0, MAX_BLOCKS);
  for (const [k, vals] of Object.entries(SLIDE_ENUMS)) if (k in s && !vals.includes(s[k] as string)) { notes.push(`slide ${id}: ${k} "${String(s[k])}" is not valid, ignored`); delete s[k]; }
  if (s.background === "image" && !s.backgroundImage) { notes.push(`slide ${id}: background "image" needs an image, ignored`); delete s.background; }
  if (typeof s.layout === "string" && s.variant !== undefined && s.variant !== "default" && !(LAYOUT_VARIANT_MAP[s.layout] ?? []).includes(String(s.variant))) { notes.push(`slide ${id}: variant "${String(s.variant)}" does not exist for ${s.layout}, ignored`); delete s.variant; }
  if (s.layout !== "freeform" && "blocks" in s && !(Array.isArray(s.blocks) && s.blocks.length)) delete s.blocks;
  if (s.layout === "freeform" && !(Array.isArray(s.blocks) && s.blocks.length)) { notes.push(`slide ${id}: freeform slide without usable blocks, shown as "content"`); s.layout = "content"; }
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
    const { col, row, w, h } = bag as Record<string, number | undefined>;
    if (col && w && col + w - 1 > GRID_COLS) out.push({ path: [...path, "w"], message: `col ${col} + w ${w} runs past column ${GRID_COLS}` });
    if (row && h && row + h - 1 > GRID_ROWS) out.push({ path: [...path, "h"], message: `row ${row} + h ${h} runs past row ${GRID_ROWS}` });
  }
  if (t === "card" && Array.isArray(bag.blocks)) (bag.blocks as LeafBlock[]).forEach((c, i) => checkBlock(c, false, [...path, "blocks", i], out));
}

export function checkBlocks(blocks: Block[], path: (string | number)[], out: Issue[]) {
  if (blocks.length > MAX_BLOCKS) out.push({ path, message: `at most ${MAX_BLOCKS} top-level blocks per slide (got ${blocks.length}); group related blocks in a card` });
  blocks.forEach((b, i) => checkBlock(b, true, [...path, i], out));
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

/** Measured average advance (em per character) of the bundled fonts at weight 400 / 700 (headless Chrome, English copy). */
const FONT_EM: Record<string, [number, number]> = {
  Inter: [0.473, 0.489], Manrope: [0.461, 0.486], "Space Grotesk": [0.492, 0.492], Sora: [0.509, 0.52], "IBM Plex Sans": [0.449, 0.472],
  Fraunces: [0.468, 0.499], "Playfair Display": [0.449, 0.46], "DM Serif Display": [0.444, 0.444], "Instrument Serif": [0.339, 0.339], "JetBrains Mono": [0.6, 0.6],
};
/** Character width factor for line-count estimates: measured advance + 8% for ragged wrapping; unknown fonts stay at the old 0.5. */
function fontCw(family: string | undefined, weight: number | undefined, tracking = 0): number {
  const m = family ? FONT_EM[family] : undefined;
  if (!m) return 0.5;
  return (((weight ?? 400) >= 600 ? m[1] : m[0]) + tracking) * 1.08;
}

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
    case "heading": return lines(b.text ?? "", width, px, fontCw(t.typography.headingFont, t.typography.headingWeight, t.typography.headingTracking) * upper) * px * 1.08;
    case "text": {
      // variant sizes are em-relative to the block size in the renderer (.v-lead 1.18em, .v-caption .8em, .v-eyebrow .7em)
      const v = b.variant ?? "body";
      const k = v === "lead" ? 1.18 : v === "caption" ? 0.8 : v === "eyebrow" ? 0.7 : v === "label" ? 0.85 : 1;
      const tpx = px * k;
      return lines(b.text ?? "", width, tpx, v === "label" || v === "eyebrow" ? 0.66 : Math.max(0.46, fontCw(t.typography.bodyFont, t.typography.bodyWeight))) * tpx * (v === "lead" ? 1.38 : 1.4);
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
    case "icon": return px * (b.variant === "plain" || !b.variant ? 1.0 : 1.9);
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

// ---------------------------------------------------------------------------------------------
// Geometry repair: overlaps and overflow are fixed, not rejected. Order of preference for text:
// step the size down, grow the block into free grid space, shrink to the floor sizes, truncate last.
// ---------------------------------------------------------------------------------------------
type Rect = { c0: number; c1: number; r0: number; r1: number };
const rectOf = (b: Block): Rect => ({ c0: b.col!, c1: b.col! + b.w! - 1, r0: b.row!, r1: b.row! + b.h! - 1 });
const hit = (a: Rect, c: Rect) => a.c0 <= c.c1 && c.c0 <= a.c1 && a.r0 <= c.r1 && c.r0 <= a.r1;
const placed = (b: Block) => [b.col, b.row, b.w, b.h].every((n) => typeof n === "number");
const NO_COLLIDE = new Set<BlockType>(["shape", "divider", "spacer"]);
/** Blocks that occupy grid space for text purposes (everything except decorations). */
const occupies = (b: Block) => !NO_COLLIDE.has(b.type as BlockType);
/** Text-like blocks may not overlap each other; cards, images and shapes may be layered. */
const SURFACES = new Set<BlockType>(["card", "image", "shape", "divider", "spacer"]);
const isTexty = (b: Block) => !SURFACES.has(b.type as BlockType);

function freeAt(blocks: Block[], self: Block, r: Rect) {
  return r.c0 >= 1 && r.c1 <= GRID_COLS && r.r0 >= 1 && r.r1 <= GRID_ROWS && !blocks.some((o) => o !== self && occupies(o) && placed(o) && hit(r, rectOf(o)));
}

function placeMissing(blocks: Block[], t: DesignTokens, density: string | undefined, notes: string[]) {
  const g = gridMetrics(t, density);
  blocks.forEach((b, i) => {
    if (placed(b)) return;
    const wide = ["heading", "text", "list", "steps", "quote", "chart"].includes(b.type);
    b.col ??= 1;
    const viz = b.type === "meter" || b.type === "diagram";
    b.w ??= viz ? Math.min(b.type === "diagram" ? 6 : 4, GRID_COLS - b.col + 1) : wide ? GRID_COLS - b.col + 1 : Math.min(4, GRID_COLS - b.col + 1);
    if (b.h === undefined && viz) b.h = 4;
    if (b.h === undefined) {
      const need = estimateHeight(b, b.w * g.colW + (b.w - 1) * g.gap, t);
      b.h = clamp(Math.ceil((need + g.gap) / (g.rowH + g.gap)), 1, GRID_ROWS);
    }
    if (b.row === undefined) {
      let row = GRID_ROWS - b.h + 1;
      for (let r = 1; r + b.h - 1 <= GRID_ROWS; r++) if (freeAt(blocks, b, { c0: b.col, c1: b.col + b.w - 1, r0: r, r1: r + b.h - 1 })) { row = r; break; }
      b.row = row;
    }
    notes.push(`blocks[${i}] ${b.type}: placed automatically at col ${b.col}, row ${b.row} (${b.w}x${b.h})`);
  });
}

/** Resolves overlaps between text-like blocks by shrinking one side (smallest relative loss), else relocating the later block. */
function resolveOverlaps(blocks: Block[], notes: string[], errors: string[]) {
  for (let pass = 0; pass < 40; pass++) {
    let pair: [number, number] | null = null;
    outer: for (let i = 0; i < blocks.length; i++) for (let j = i + 1; j < blocks.length; j++) {
      const a = blocks[i], c = blocks[j];
      if (!isTexty(a) || !isTexty(c) || !placed(a) || !placed(c)) continue;
      if (hit(rectOf(a), rectOf(c))) { pair = [i, j]; break outer; }
    }
    if (!pair) return;
    const A = blocks[pair[0]], B = blocks[pair[1]];
    const ra = rectOf(A), rb = rectOf(B);
    type Fix = { cost: number; apply: () => void };
    const fixes: Fix[] = [];
    // horizontal: one starts to the right of the other's start
    if (rb.c0 > ra.c0 && rb.c0 - ra.c0 >= 2) fixes.push({ cost: (ra.c1 - rb.c0 + 1) / A.w!, apply: () => { A.w = rb.c0 - ra.c0; } });
    if (rb.c0 > ra.c0 && rb.c1 - ra.c1 >= 2 && ra.c1 < rb.c1) fixes.push({ cost: (ra.c1 - rb.c0 + 1) / B.w! + 0.05, apply: () => { B.col = ra.c1 + 1; B.w = rb.c1 - ra.c1; } });
    if (ra.c0 > rb.c0 && ra.c0 - rb.c0 >= 2) fixes.push({ cost: (rb.c1 - ra.c0 + 1) / B.w!, apply: () => { B.w = ra.c0 - rb.c0; } });
    if (ra.c0 > rb.c0 && ra.c1 - rb.c1 >= 2 && rb.c1 < ra.c1) fixes.push({ cost: (rb.c1 - ra.c0 + 1) / A.w! + 0.05, apply: () => { A.col = rb.c1 + 1; A.w = ra.c1 - rb.c1; } });
    // vertical
    if (rb.r0 > ra.r0) fixes.push({ cost: (ra.r1 - rb.r0 + 1) / A.h! + 0.1, apply: () => { A.h = rb.r0 - ra.r0; } });
    if (ra.r0 > rb.r0) fixes.push({ cost: (rb.r1 - ra.r0 + 1) / B.h! + 0.1, apply: () => { B.h = ra.r0 - rb.r0; } });
    fixes.sort((x, y) => x.cost - y.cost);
    const before = `${B.type} (cols ${rb.c0}-${rb.c1}, rows ${rb.r0}-${rb.r1}) vs ${A.type} (cols ${ra.c0}-${ra.c1}, rows ${ra.r0}-${ra.r1})`;
    if (fixes.length && fixes[0].cost < 0.75) { fixes[0].apply(); notes.push(`overlap resolved by resizing: ${before}`); continue; }
    // relocate B to the first free spot (same size, then shorter/narrower)
    let moved = false;
    for (const scale of [1, 0.75, 0.5]) {
      const h = Math.max(1, Math.round(B.h! * scale)), w = Math.max(1, Math.round(B.w! * (scale === 1 ? 1 : 0.85)));
      for (let r = 1; r + h - 1 <= GRID_ROWS && !moved; r++) for (let c = 1; c + w - 1 <= GRID_COLS && !moved; c++) {
        const rect = { c0: c, c1: c + w - 1, r0: r, r1: r + h - 1 };
        if (!blocks.some((o) => o !== B && isTexty(o) && placed(o) && hit(rect, rectOf(o)))) { B.col = c; B.row = r; B.w = w; B.h = h; moved = true; }
      }
      if (moved) break;
    }
    if (moved) { notes.push(`overlap resolved by moving: ${before}`); continue; }
    errors.push(`no free space for ${B.type} on the grid; the slide has too much text for one canvas, split it over two slides`);
    return;
  }
}

// readable floors: type is only stepped down this far; below that the text is shortened instead
const MIN_SIZE: Partial<Record<BlockType, (typeof SIZES)[number]>> = { heading: "xl", text: "s", list: "s", quote: "m", stat: "xl", steps: "s", icon: "l" };
const SIZED = new Set<BlockType>(["heading", "text", "list", "stat", "quote", "icon", "steps"]);
const sizeOf = (b: Block | LeafBlock) => (b.size ?? BLOCK_SPECS[b.type as BlockType].defaultSize ?? "m") as (typeof SIZES)[number];
/** Steps a block's type size down; returns false when it is at its floor. */
function stepDown(b: Block | LeafBlock, floorToo = false): boolean {
  const type = b.type as BlockType;
  if (!SIZED.has(type)) return false;
  const cur = sizeIndex(sizeOf(b));
  const floor = sizeIndex(MIN_SIZE[type] ?? "xs");
  if (cur <= floor) return false;
  b.size = floorToo ? SIZES[floor] : SIZES[cur - 1];
  return true;
}
const trunc = (s: string | undefined, max: number) => {
  if (!s || s.length <= max) return s;
  const cut = s.slice(0, Math.max(8, max - 1));
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.\-–]+$/, "") + "…";
};
/** Shortens the longest text in a block by 25%; false when nothing left to cut. */
function truncateOnce(b: Block | LeafBlock): boolean {
  const kids = (b as Block).blocks as LeafBlock[] | undefined;
  if (kids?.length) {
    const cand = kids.slice().sort((x, y) => textLen(y) - textLen(x))[0];
    return cand ? truncateOnce(cand) : false;
  }
  if (b.type === "list" || b.type === "steps") {
    const items = b.items ?? [];
    const withDetail = items.filter((i) => i.detail);
    if (withDetail.length) { // details go first, they are secondary
      const it = withDetail.sort((x, y) => y.detail!.length - x.detail!.length)[0];
      if (it.detail!.length > 24) it.detail = trunc(it.detail, Math.floor(it.detail!.length * 0.7)); else delete it.detail;
      return true;
    }
    const it = items.slice().sort((x, y) => y.text.length - x.text.length)[0];
    if (it && it.text.length > 28) { it.text = trunc(it.text, Math.floor(it.text.length * 0.75))!; return true; }
    if (items.length > 2) { items.pop(); return true; }
    return false;
  }
  const key = (b.type === "stat" ? (b.detail ? "detail" : "label") : "text") as "text" | "detail" | "label";
  const cur = b[key];
  if (typeof cur === "string" && cur.length > 28) { (b as Record<string, unknown>)[key] = trunc(cur, Math.floor(cur.length * 0.75)); return true; }
  if (b.type === "stat" && b.detail) { delete b.detail; return true; }
  return false;
}
const textLen = (b: Block | LeafBlock): number => ((b as Block).blocks ?? []).reduce((s, k) => s + textLen(k), 0) + (b.text?.length ?? 0) + (b.detail?.length ?? 0) + (b.label?.length ?? 0) + (b.items ?? []).reduce((s, i) => s + i.text.length + (i.detail?.length ?? 0), 0);

function growInto(blocks: Block[], b: Block, g: ReturnType<typeof gridMetrics>, t: DesignTokens): boolean {
  let grew = false;
  const fits = () => estimateHeight(b, b.w! * g.colW + (b.w! - 1) * g.gap, t) <= (b.h! * g.rowH + (b.h! - 1) * g.gap) * 1.02;
  while (!fits() && b.row! + b.h! - 1 < GRID_ROWS && freeAt(blocks, b, { ...rectOf(b), r1: b.row! + b.h! })) { b.h!++; grew = true; }
  // Surfaces (cards, stats) keep their width: widening one card makes a row of siblings uneven.
  if (SURFACES.has(b.type as BlockType) || b.type === "stat") return grew;
  let guard = 0;
  while (!fits() && guard++ < GRID_COLS) {
    const r = rectOf(b);
    if (r.c1 < GRID_COLS && freeAt(blocks, b, { ...r, c1: r.c1 + 1 })) { b.w!++; grew = true; }
    else if (r.c0 > 1 && freeAt(blocks, b, { ...r, c0: r.c0 - 1 })) { b.col!--; b.w!++; grew = true; }
    else break;
  }
  return grew;
}

/** Repairs placement, overlaps and text overflow in place of rejecting. Errors only when a slide cannot be laid out at all. */
export function repairGeometry(blocks: Block[], t: DesignTokens, density: string | undefined, notes: string[], errors: string[]): Block[] {
  const g = gridMetrics(t, density);
  const out = structuredClone(blocks);
  placeMissing(out, t, density, notes);
  resolveOverlaps(out, notes, errors);
  if (errors.length) return out;
  const dims = (b: Block) => ({ width: b.w! * g.colW + (b.w! - 1) * g.gap, height: b.h! * g.rowH + (b.h! - 1) * g.gap });
  out.forEach((b, i) => {
    const type = b.type as BlockType;
    const adjustable = ["heading", "text", "list", "stat", "quote", "steps", "icon", "card"].includes(type);
    if (!adjustable) return;
    const label = `blocks[${i}] ${type}`;
    const need = () => estimateHeight(b, dims(b).width, t);
    const overflow = () => need() > dims(b).height * 1.02 || (type === "stat" && statWidth(b, t) > dims(b).width);
    if (!overflow()) return;
    const actions: string[] = [];
    const shrinkAll = (toFloor: boolean) => {
      if (type === "card") { let any = false; for (const k of (b.blocks ?? []) as LeafBlock[]) any = stepDown(k, toFloor) || any; return any; }
      return stepDown(b, toFloor);
    };
    // steps laid out in a row become unreadable when each item gets a narrow slice: switch to a column
    if (type === "steps" && (b.direction ?? "row") === "row" && (b.items?.length ?? 0) >= 3 && dims(b).width / b.items!.length < 190) { b.direction = "column"; actions.push("vertical"); }
    // 1) use free grid space first (keeps type large)
    if (overflow() && growInto(out, b, g, t)) actions.push("grown");
    // 2) step the type size down, a little at a time
    for (let k = 0; k < 2 && overflow(); k++) if (shrinkAll(false)) { if (!actions.includes("size")) actions.push("size"); } else break;
    // 3) smaller sizes still, tighter card padding
    if (overflow()) {
      for (let k = 0; k < 6 && overflow(); k++) if (!shrinkAll(false)) break; else if (!actions.includes("size")) actions.push("size");
      if (type === "card" && overflow() && (b.pad ?? "m") !== "s" && (b.pad ?? "m") !== "none") { b.pad = "s"; actions.push("padding"); }
      if (type === "card" && overflow() && (b.gap ?? "m") !== "s" && (b.gap ?? "m") !== "none") { b.gap = "s"; }
    }
    // 4) last resort: shorten text
    let cuts = 0;
    while (overflow() && cuts < 40 && truncateOnce(b)) { cuts++; if (shrinkAll(false)) actions.push("size"); }
    if (cuts) actions.push("shortened");
    if (overflow() && type !== "stat" && need() > dims(b).height * 1.6) errors.push(`${label} cannot be fitted into the ${b.w} col x ${b.h} row area`);
    if (actions.length) notes.push(`${label} adjusted to fit (${[...new Set(actions)].join(", ")}) in ${b.w}x${b.h} cells`);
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
Slide: {id, layout:"freeform", arrange?, blocks: Block[] (max ${MAX_BLOCKS}), background?, density?, notes?}. The slide needs no title/eyebrow fields: write them as heading/text blocks. Put a short descriptive heading in the first block so the outline reads well.
COMPOSITION (preferred, hard to get wrong): set the slide field arrange to "hero" | "split" | "cards" | "bento" and list the blocks in reading order WITHOUT col/row/w/h. The engine places them on equal columns with aligned edges and vertical centring, so the slide is balanced by construction. List heading/eyebrow/lead text blocks first, then the tiles (cards, stat, meter, diagram, chart, image, list, steps).
  hero = headline cluster on the left (up to 9 cols) with a row of 2-3 tiles (stats, meters) under it; an image goes right; shapes are decoration. Good: eyebrow, heading, lead, 3 stats.
  split = text cluster left (6 cols), tiles stacked on the right (6 cols): a diagram/chart/meter plus 1-2 cards. Good: heading, lead, one diagram + one callout card.
  cards = heading across the top, then 2-6 equal cards (or meters) in one or two rows. Good: heading + 3 cards each with an icon, a heading and 1-2 lines.
  bento = heading, then ONE big focal tile (first tile) plus 2-4 smaller tiles beside it. Good: heading + [diagram or accent card] + 2 stats.
Only give explicit col/row/w/h (and no arrange) for a layout these cannot express; never mix placed and unplaced blocks on one slide. Placed blocks: col (1-${GRID_COLS}), row (1-${GRID_ROWS}), w (1-${GRID_COLS}), h (1-${GRID_ROWS}); col+w-1 <= ${GRID_COLS} and row+h-1 <= ${GRID_ROWS}. Blocks inside a card flow in order and take no placement.
Balance rules for placed layouts: sibling cards share w, h, row and inner type sizes (same heading size, same text size); keep one left edge and one right edge (cols 1 and 12); text clusters and tile groups are centred vertically in the free space; never leave one half of the slide empty while the other is full.
Common optional fields: align start|center|end (horizontal), valign start|center|end (vertical), size ${SIZES.join("|")} (type scale from the design tokens, not px), tone ${TONES.join("|")}, enter ${ENTERS.join("|")} (entrance; auto follows the deck's motion preset), order 0-40 (entrance stagger; default = block order), grow (inside a card row/column, fill remaining space), bleed (extend to the slide edge on the sides where the block touches the grid edge), layer back|front (shapes sit back by default).
tone: text blocks use it as text colour (accent, muted, c1..c6 = chart palette). Cards, badges, buttons and shapes use it as fill (accent, inverse = contrasting panel, surface, soft = accent tint, c1..c6).
Inline marks inside text: *accent word*, **bold**, line break with \\n. Nothing else (no HTML, no markdown links).
Block types:
${BLOCK_TYPES.map((t) => f(t)).join("\n")}
shape kinds: ${SHAPES.join(", ")}. Shapes are decorations placed on the same grid and may overlap anything; text blocks must not overlap each other (cards, images and shapes can be overlaid).
Slide backgrounds for any layout: default|surface|accent|inverse|gradient|aurora|dots|grid|image (image needs backgroundImage). density compact|comfortable|airy tightens or loosens margins and gaps.`;
}

/**
 * Fallback for a slide that cannot be laid out as asked: keeps its words and puts them in the closest fixed layout
 * (stat / timeline / content / section). Returns null when the slide has no text to keep.
 */
export function simplifySlide(raw: unknown): Record<string, unknown> | null {
  const s = repairSlide(raw).slide;
  const leaves: LeafBlock[] = [];
  const walk = (bs: unknown) => { for (const b of (Array.isArray(bs) ? bs : []) as Block[]) { if (b?.type === "card") walk((b as Block).blocks); else if (b) leaves.push(b as LeafBlock); } };
  walk(s.blocks);
  const str1 = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const heading = leaves.find((b) => b.type === "heading");
  const title = trunc(str1(s.title) ?? str1(heading?.text) ?? str1((s.quote as { text?: string } | undefined)?.text) ?? str1(leaves.find((b) => b.type === "text")?.text), 120);
  if (!title) return null;
  const out: Record<string, unknown> = { id: s.id, title };
  if (str1(s.eyebrow) ?? str1(leaves.find((b) => b.type === "badge")?.text)) out.eyebrow = trunc(str1(s.eyebrow) ?? str1(leaves.find((b) => b.type === "badge")?.text), 60);
  if (s.background) out.background = s.background;
  const stats = [...((s.stats as unknown[]) ?? []), ...leaves.filter((b) => b.type === "stat").map((b) => ({ value: b.value, label: b.label ?? "", detail: b.detail }))].filter((x) => (x as { value?: string }).value);
  const stepItems = leaves.filter((b) => b.type === "steps").flatMap((b) => b.items ?? []);
  const bullets: { text: string; detail?: string }[] = [
    ...(((s.bullets as { text: string; detail?: string }[]) ?? [])),
    ...leaves.filter((b) => b.type === "list").flatMap((b) => b.items ?? []),
    ...leaves.filter((b) => b.type === "text" && b !== heading && str1(b.text) && b.text !== title).map((b) => ({ text: b.text! })),
    ...(((s.columns as { title: string; body?: string }[]) ?? []).map((c) => ({ text: c.title, detail: c.body }))),
  ].filter((b) => str1(b.text));
  if (stats.length >= 2) { out.layout = "stat"; out.stats = stats.slice(0, 4); return out; }
  if (stepItems.length >= 3) { out.layout = "timeline"; out.bullets = stepItems.slice(0, 6); return out; }
  if (bullets.length) { out.layout = "content"; out.bullets = bullets.slice(0, 6); return out; }
  if (str1(s.body) || str1(s.subtitle)) { out.layout = "content"; out.body = trunc(str1(s.body) ?? str1(s.subtitle), 600); return out; }
  out.layout = "section";
  return out;
}
