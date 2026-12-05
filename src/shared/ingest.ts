/**
 * Deterministic design extraction from an uploaded HTML deck (no AI, no network).
 * Reads CSS only (style blocks, style attributes, linked CSS files supplied by the caller) plus
 * structural counts. It never returns text content from the deck: only colors, fonts, sizes,
 * spacing, radius, CSS variable names/values, class-name vocabulary and layout features.
 */
import fonts from "./fonts.generated.json";
import { DEFAULT_TOKENS, DesignTokensSchema, deepMerge, isDark, luminance, type DesignTokens } from "./tokens";

type FontEntry = { family: string; category: string };
const FONTS = fonts as Record<string, FontEntry>;

export interface Counted<T = string> { value: T; count: number }
export interface Extracted {
  version: 1;
  bytes: number;
  colors: { all: Counted[]; background: Counted[]; text: Counted[]; border: Counted[]; gradientCount: number };
  cssVars: { name: string; value: string }[];
  fonts: { families: Counted[]; googleFonts: string[]; fontFaces: string[]; headingFamily: string | null; bodyFamily: string | null };
  typeScale: { px: number; count: number; selectors: string[] }[];
  bodySize: number | null;
  weights: Counted<number>[];
  headingTracking: number | null;
  uppercaseHeadings: boolean;
  spacing: Counted<number>[];
  radius: Counted<number>[];
  shadows: number;
  layout: { grid: number; flex: number; gridTemplates: Counted[]; absolute: number; clipPath: number; backdropFilter: number; keyframes: number; transitions: number; mediaQueries: number; aspectRatio: number };
  structure: { sections: number; slides: number; svg: number; img: number; video: number; canvas: number; table: number; scripts: number; libraries: string[]; headings: Record<string, number> };
  classVocabulary: Counted[];
}

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

function top<T>(m: Map<T, number>, n: number): Counted<T>[] {
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([value, count]) => ({ value, count }));
}
const bump = <T,>(m: Map<T, number>, k: T, by = 1) => m.set(k, (m.get(k) ?? 0) + by);

// ---- colors ----
const clamp255 = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
const toHex = (r: number, g: number, b: number) => "#" + [r, g, b].map((v) => clamp255(v).toString(16).padStart(2, "0")).join("");
function hslToRgb(h: number, s: number, l: number) {
  s /= 100; l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}
const NAMED: Record<string, string> = { white: "#ffffff", black: "#000000" };
const COLOR_RE = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b|rgba?\([^)]*\)|hsla?\([^)]*\)|\b(?:white|black)\b/g;

/** Normalizes one CSS color to #rrggbb. Mostly-transparent colors are ignored (overlays, not palette). */
export function normalizeColor(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (NAMED[s]) return NAMED[s];
  if (s.startsWith("#")) {
    let h = s.slice(1);
    if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
    if (h.length === 8) { if (parseInt(h.slice(6), 16) < 128) return null; h = h.slice(0, 6); }
    return /^[0-9a-f]{6}$/.test(h) ? `#${h}` : null;
  }
  const nums = s.match(/-?[\d.]+%?/g)?.map((x) => x) ?? [];
  if (s.startsWith("rgb") && nums.length >= 3) {
    const v = nums.slice(0, 3).map((x) => (x.endsWith("%") ? parseFloat(x) * 2.55 : parseFloat(x)));
    const a = nums[3] !== undefined ? (nums[3].endsWith("%") ? parseFloat(nums[3]) / 100 : parseFloat(nums[3])) : 1;
    if (a < 0.5) return null;
    return toHex(v[0], v[1], v[2]);
  }
  if (s.startsWith("hsl") && nums.length >= 3) {
    const a = nums[3] !== undefined ? (nums[3].endsWith("%") ? parseFloat(nums[3]) / 100 : parseFloat(nums[3])) : 1;
    if (a < 0.5) return null;
    const [r, g, b] = hslToRgb(parseFloat(nums[0]), parseFloat(nums[1]), parseFloat(nums[2]));
    return toHex(r, g, b);
  }
  return null;
}

// ---- lengths ----
/** px for a CSS length; clamp()/min()/max() use the largest px-ish value (the desktop size). */
export function toPx(raw: string, rootPx = 16): number | null {
  const vals = [...raw.matchAll(/(-?[\d.]+)(px|rem|em|vw|vh|pt)?\b/g)].map((m) => {
    const n = parseFloat(m[1]);
    switch (m[2]) {
      case "rem": case "em": return n * rootPx;
      case "pt": return n * 1.333;
      case "vw": return n * 19.2; // on a 1920 wide canvas
      case "vh": return n * 10.8;
      case "px": return n;
      default: return m[2] === undefined && /^\s*0\s*$/.test(raw) ? 0 : null;
    }
  }).filter((v): v is number => v !== null && Number.isFinite(v));
  if (!vals.length) return null;
  return Math.round(Math.max(...vals) * 10) / 10;
}

interface Rule { selector: string; decls: [string, string][] }
function parseRules(css: string): Rule[] {
  const out: Rule[] = [];
  // Innermost blocks only: handles @media/@supports nesting one level without a full parser.
  for (const m of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const selector = m[1].trim().replace(/\s+/g, " ").slice(-200);
    if (selector.startsWith("@font-face") || /^(from|to|\d+%)/.test(selector)) { out.push({ selector, decls: parseDecls(m[2]) }); continue; }
    out.push({ selector, decls: parseDecls(m[2]) });
  }
  return out;
}
function parseDecls(body: string): [string, string][] {
  return body.split(/;(?![^(]*\))/).map((d) => {
    const i = d.indexOf(":");
    return i < 0 ? null : ([d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim().replace(/\s*!important$/, "")] as [string, string]);
  }).filter((d): d is [string, string] => !!d && !!d[0] && !!d[1]);
}

const firstFamily = (v: string) => v.split(",")[0].trim().replace(/^["']|["']$/g, "");
const GENERIC = new Set(["serif", "sans-serif", "monospace", "system-ui", "inherit", "initial", "cursive", "-apple-system", "ui-sans-serif", "ui-serif", "ui-monospace", "var"]);
const LIBS: [RegExp, string][] = [[/reveal(\.min)?\.js|reveal\.js/i, "reveal.js"], [/gsap|greensock/i, "gsap"], [/chart(\.umd)?(\.min)?\.js|chart\.js/i, "chart.js"], [/d3(\.v\d)?(\.min)?\.js/i, "d3"], [/tailwind/i, "tailwind"], [/impress(\.min)?\.js/i, "impress.js"], [/three(\.module)?(\.min)?\.js/i, "three.js"], [/anime(\.min)?\.js/i, "anime.js"], [/lottie/i, "lottie"], [/mermaid/i, "mermaid"], [/katex|mathjax/i, "math"]];

export function extractDesign(html: string, extraCss: string[] = []): Extracted {
  const styleBlocks = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
  const inline = [...html.matchAll(/\sstyle\s*=\s*("([^"]*)"|'([^']*)')/gi)].map((m) => `x{${(m[2] ?? m[3] ?? "").replace(/&quot;/g, '"')}}`);
  const css = stripComments([...styleBlocks, ...extraCss, ...inline].join("\n"));
  const rules = parseRules(css);

  // CSS custom properties (prefer :root-ish definitions; first wins).
  const vars = new Map<string, string>();
  for (const r of rules) for (const [p, v] of r.decls) if (p.startsWith("--") && !vars.has(p) && vars.size < 300) vars.set(p, v.slice(0, 200));
  const resolve = (v: string, depth = 0): string => depth > 4 ? v : v.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)/g, (_, n, fb) => resolve(vars.get(n) ?? fb ?? "", depth + 1));

  const all = new Map<string, number>(), bg = new Map<string, number>(), text = new Map<string, number>(), border = new Map<string, number>();
  let gradientCount = 0;
  const families = new Map<string, number>(), fontFaces = new Set<string>();
  const sizes = new Map<number, { count: number; selectors: Set<string> }>();
  const bodySizes: number[] = [];
  const weights = new Map<number, number>(), spacing = new Map<number, number>(), radius = new Map<number, number>(), templates = new Map<string, number>();
  const headingFamilies = new Map<string, number>(), bodyFamilies = new Map<string, number>();
  const tracking: number[] = [];
  let uppercaseHeadings = 0, shadows = 0;
  const layout = { grid: 0, flex: 0, gridTemplates: [] as Counted[], absolute: 0, clipPath: 0, backdropFilter: 0, keyframes: (css.match(/@keyframes/g) ?? []).length, transitions: 0, mediaQueries: (css.match(/@media/g) ?? []).length, aspectRatio: 0 };

  for (const r of rules) {
    const sel = r.selector.toLowerCase();
    const isHeading = /(^|[\s,>+~])h[1-3]\b|title|headline|heading|display|hero/.test(sel);
    const isBody = /(^|[\s,])(body|html|:root|p)\b|\.text|\.body|^x$/.test(sel);
    if (sel.startsWith("@font-face")) {
      const fam = r.decls.find(([p]) => p === "font-family");
      if (fam) fontFaces.add(firstFamily(fam[1]));
      continue;
    }
    for (const [prop, rawValue] of r.decls) {
      if (prop.startsWith("--")) continue;
      const value = resolve(rawValue);
      if (/gradient\(/.test(value)) gradientCount++;
      const colors = value.match(COLOR_RE) ?? [];
      for (const c of colors) {
        const hex = normalizeColor(c);
        if (!hex) continue;
        bump(all, hex);
        if (prop.startsWith("background")) bump(bg, hex);
        else if (prop === "color" || prop === "fill" || prop === "-webkit-text-fill-color") bump(text, hex);
        else if (prop.startsWith("border") || prop.startsWith("outline")) bump(border, hex);
      }
      if (prop === "font-family") {
        const f = firstFamily(value);
        if (f && !GENERIC.has(f.toLowerCase())) {
          bump(families, f);
          if (isHeading) bump(headingFamilies, f);
          if (isBody) bump(bodyFamilies, f);
        }
      } else if (prop === "font") {
        const m = value.match(/(?:\d[\w.%]*\s*(?:\/\s*[\w.%]+)?\s+)(.+)$/);
        if (m) { const f = firstFamily(m[1]); if (f && !GENERIC.has(f.toLowerCase())) bump(families, f); }
      } else if (prop === "font-size") {
        const px = toPx(value);
        if (px && px >= 8 && px <= 400) {
          const k = Math.round(px);
          if (/(^|[\s,])(body|html|:root|p)$/.test(sel) || /^(body|html|:root|p)\b/.test(sel)) bodySizes.push(px);
          const e = sizes.get(k) ?? { count: 0, selectors: new Set<string>() };
          e.count++; if (e.selectors.size < 4 && sel !== "x") e.selectors.add(sel.slice(0, 40));
          sizes.set(k, e);
        }
      } else if (prop === "font-weight") {
        const w = value === "bold" ? 700 : value === "normal" ? 400 : parseInt(value, 10);
        if (w >= 100 && w <= 900) bump(weights, w);
      } else if (prop === "letter-spacing" && isHeading) {
        const m = value.match(/(-?[\d.]+)(em|px)?/);
        if (m) tracking.push(m[2] === "px" ? parseFloat(m[1]) / 48 : parseFloat(m[1]));
      } else if (prop === "text-transform" && isHeading && value === "uppercase") uppercaseHeadings++;
      else if (/^(padding|margin|gap|row-gap|column-gap)(-|$)/.test(prop)) {
        for (const part of value.split(/\s+/)) { const px = toPx(part); if (px && px > 0 && px <= 400) bump(spacing, Math.round(px)); }
      } else if (prop.startsWith("border") && prop.endsWith("radius")) {
        const px = toPx(value.split(/\s+/)[0]);
        if (px !== null && px < 200 && !/%/.test(value)) bump(radius, Math.round(px));
      } else if (prop === "box-shadow" && value !== "none") shadows++;
      else if (prop === "display") { if (/grid/.test(value)) layout.grid++; if (/flex/.test(value)) layout.flex++; }
      else if (prop === "grid-template-columns") bump(templates, value.replace(/\s+/g, " ").slice(0, 60));
      else if (prop === "position" && value === "absolute") layout.absolute++;
      else if (prop === "clip-path") layout.clipPath++;
      else if (prop.includes("backdrop-filter")) layout.backdropFilter++;
      else if (prop.startsWith("transition") || prop.startsWith("animation")) layout.transitions++;
      else if (prop === "aspect-ratio") layout.aspectRatio++;
    }
  }
  layout.gridTemplates = top(templates, 8);

  const googleFonts = [...new Set([...html.matchAll(/fonts\.googleapis\.com\/css2?\?([^"'\s>]+)/gi)].flatMap((m) =>
    [...m[1].replace(/&amp;/g, "&").matchAll(/family=([^&:]+)/g)].map((f) => decodeURIComponent(f[1].replace(/\+/g, " ")))))].slice(0, 12);

  const classes = new Map<string, number>();
  for (const m of html.matchAll(/\sclass\s*=\s*["']([^"']{1,400})["']/gi)) for (const c of m[1].split(/\s+/)) if (/^[a-z][\w-]{1,40}$/i.test(c)) bump(classes, c.toLowerCase());
  const scripts = [...html.matchAll(/<script\b[^>]*>/gi)];
  const scriptSrcs = scripts.map((m) => m[0]).join(" ");
  const libs = LIBS.filter(([re]) => re.test(scriptSrcs) || re.test(html.slice(0, 200_000).match(/<script[^>]*>[\s\S]{0,400}/gi)?.join(" ") ?? "")).map(([, n]) => n);
  const count = (re: RegExp) => (html.match(re) ?? []).length;
  const headings: Record<string, number> = {};
  for (const h of ["h1", "h2", "h3", "h4"]) headings[h] = count(new RegExp(`<${h}\\b`, "gi"));

  const famTop = top(families, 10);
  const headingFamily = top(headingFamilies, 1)[0]?.value ?? famTop[0]?.value ?? null;
  const bodyFamily = top(bodyFamilies, 1)[0]?.value ?? famTop.find((f) => f.value !== headingFamily)?.value ?? famTop[0]?.value ?? null;

  return {
    version: 1,
    bytes: html.length,
    colors: { all: top(all, 24), background: top(bg, 10), text: top(text, 10), border: top(border, 8), gradientCount },
    cssVars: [...vars.entries()].slice(0, 120).map(([name, value]) => ({ name, value })),
    fonts: { families: famTop, googleFonts, fontFaces: [...fontFaces].slice(0, 12), headingFamily, bodyFamily },
    bodySize: bodySizes.length ? Math.round(bodySizes[0]) : null,
    typeScale: [...sizes.entries()].sort((a, b) => b[0] - a[0]).slice(0, 16).map(([px, e]) => ({ px, count: e.count, selectors: [...e.selectors] })),
    weights: top(weights, 6),
    headingTracking: tracking.length ? Math.round((tracking.reduce((a, b) => a + b, 0) / tracking.length) * 1000) / 1000 : null,
    uppercaseHeadings: uppercaseHeadings > 0,
    spacing: top(spacing, 12),
    radius: top(radius, 8),
    shadows,
    layout,
    structure: {
      sections: count(/<section\b/gi), slides: count(/class\s*=\s*["'][^"']*\bslide\b/gi), svg: count(/<svg\b/gi), img: count(/<img\b/gi), video: count(/<video\b/gi),
      canvas: count(/<canvas\b/gi), table: count(/<table\b/gi), scripts: scripts.length, libraries: libs, headings,
    },
    classVocabulary: top(classes, 40),
  };
}

// ---- heuristic mapping to Vellum tokens (used as-is when no AI token is configured, and as the AI's starting point) ----
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const saturation = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  return mx === 0 ? 0 : (mx - mn) / mx;
};
const mix = (a: string, b: string, t: number) => toHex(...([1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t) as [number, number, number]));

/** Closest installed font: exact name, else same category by name hints. */
export function closestFont(name: string | null | undefined, role: "heading" | "body"): string {
  const fallback = role === "heading" ? DEFAULT_TOKENS.typography.headingFont : DEFAULT_TOKENS.typography.bodyFont;
  if (!name) return fallback;
  const exact = Object.keys(FONTS).find((f) => f.toLowerCase() === name.toLowerCase());
  if (exact) return exact;
  const n = name.toLowerCase();
  if (/mono|code|courier/.test(n)) return "JetBrains Mono";
  if (/serif|garamond|times|georgia|playfair|lora|merriweather|baskerville|bodoni|caslon|didot|libre|crimson|cormorant|dm serif|fraunces|newsreader|literata|source serif/.test(n) && !/sans/.test(n)) {
    return /display|playfair|bodoni|didot|abril/.test(n) ? "Playfair Display" : /instrument|cormorant|garamond/.test(n) ? "Instrument Serif" : "Fraunces";
  }
  if (/grotesk|space|archivo|neue|helvetica|arial/.test(n)) return role === "heading" ? "Space Grotesk" : "Inter";
  if (/sora|poppins|montserrat|outfit|jakarta|urbanist|lexend|clash|satoshi|general/.test(n)) return role === "heading" ? "Sora" : "Manrope";
  if (/plex|ibm/.test(n)) return "IBM Plex Sans";
  if (/manrope|nunito|dm sans|work sans|rubik|figtree|geist|onest/.test(n)) return "Manrope";
  return "Inter";
}

export interface Proposal { name: string; description: string; tokens: DesignTokens; rules: Record<string, unknown> }

export function heuristicProposal(x: Extracted, fileName = "Uploaded deck"): Proposal {
  const bgTop = x.colors.background[0]?.value ?? x.colors.all.find((c) => luminance(c.value) < 0.05 || luminance(c.value) > 0.85)?.value ?? DEFAULT_TOKENS.colors.background;
  const background = bgTop;
  const dark = isDark(background);
  const textCands = [...x.colors.text, ...x.colors.all].map((c) => c.value).filter((c) => contrast(c, background) >= 4.5);
  const text = textCands[0] ?? (dark ? "#f5f5f5" : "#111111");
  const mutedCand = [...x.colors.text, ...x.colors.all].map((c) => c.value).find((c) => c !== text && contrast(c, background) >= 2.5 && contrast(c, background) < contrast(text, background) && saturation(c) < 0.3);
  const muted = mutedCand ?? mix(text, background, 0.4);
  const surfaceCand = x.colors.background.map((c) => c.value).find((c) => c !== background && contrast(c, background) < 1.6);
  const surface = surfaceCand ?? mix(background, text, 0.06);
  const vivid = x.colors.all.map((c) => c.value).filter((c) => saturation(c) > 0.35 && c !== background && contrast(c, background) > 1.8);
  const accent = vivid[0] ?? (dark ? "#f2c14e" : "#c4532d");
  const accentContrast = contrast("#ffffff", accent) >= contrast("#111111", accent) ? "#ffffff" : "#111111";
  const chart = [...new Set([accent, ...vivid.slice(1), text, muted])].slice(0, 6);
  while (chart.length < 3) chart.push(mix(accent, background, 0.4 * chart.length));

  // Type scale: base = most-used size in 18..40 scaled to a 1920 canvas; ratio from the biggest heading.
  const sizes = x.typeScale;
  const bodyPx = (x.bodySize && x.bodySize >= 12 && x.bodySize <= 40 ? x.bodySize : null) ?? sizes.filter((s) => s.px >= 16 && s.px <= 40).sort((a, b) => b.count - a.count)[0]?.px ?? 20;
  const canvasScale = bodyPx < 22 ? 1.5 : 1; // web decks are often authored at ~1280px wide
  const baseSize = Math.max(20, Math.min(44, Math.round(bodyPx * canvasScale)));
  const biggest = sizes[0]?.px ?? bodyPx * 3;
  const ratio = Math.max(1.1, Math.min(1.6, Math.round(((biggest * canvasScale) / baseSize) ** (1 / 5) * 1000) / 1000));
  const heavy = x.weights.map((w) => w.value).filter((w) => w >= 500).sort((a, b) => b - a)[0];
  const radiusPx = x.radius.filter((r) => r.value > 0)[0]?.value ?? (x.radius[0]?.value ?? DEFAULT_TOKENS.layout.radius);
  const densePad = x.spacing.slice(0, 5).reduce((a, s) => a + s.value, 0) / Math.max(1, Math.min(5, x.spacing.length));

  const tokens = DesignTokensSchema.parse(deepMerge(DEFAULT_TOKENS, {
    colors: { background, surface, text, muted, accent, accentContrast, chart },
    typography: {
      headingFont: closestFont(x.fonts.headingFamily ?? x.fonts.googleFonts[0], "heading"),
      bodyFont: closestFont(x.fonts.bodyFamily ?? x.fonts.googleFonts[1] ?? x.fonts.googleFonts[0], "body"),
      baseSize, scale: ratio, headingWeight: Math.min(900, Math.max(300, heavy ?? 600)), bodyWeight: 400,
      headingTracking: Math.max(-0.08, Math.min(0.1, x.headingTracking ?? -0.02)), headingCase: x.uppercaseHeadings ? "uppercase" : "none",
    },
    layout: { aspect: "16:9", margin: densePad < 12 ? 88 : densePad > 32 ? 136 : 112, radius: Math.max(0, Math.min(48, Math.round(radiusPx))), density: densePad < 12 ? "compact" : densePad > 32 ? "airy" : "comfortable", align: "left" },
    images: { radius: Math.max(0, Math.min(64, Math.round(radiusPx))), overlay: "gradient", grayscale: false },
    background: { texture: x.colors.gradientCount > 2 ? "glow" : "none", accentSlides: false },
  }));
  const original = { headingFont: x.fonts.headingFamily, bodyFont: x.fonts.bodyFamily, googleFonts: x.fonts.googleFonts };
  return {
    name: `${fileName.replace(/\.html?$/i, "").replace(/[-_]+/g, " ").trim().slice(0, 60) || "Uploaded"} system`,
    description: `Imported from HTML: ${dark ? "dark" : "light"} canvas, ${tokens.typography.headingFont} headings, accent ${accent}.`,
    tokens,
    rules: {
      typography: [`Headings in ${tokens.typography.headingFont}${original.headingFont && original.headingFont !== tokens.typography.headingFont ? ` (original: ${original.headingFont})` : ""}, weight ${tokens.typography.headingWeight}.`, `Body ${baseSize}px on the 1920 canvas, ratio ${ratio}.`],
      layout: describeLayout(x),
      do: [x.colors.gradientCount ? "Use subtle gradients for depth." : "Keep backgrounds flat.", `Round corners at ${tokens.layout.radius}px.`],
      dont: [`Don't introduce colors outside the palette (${chart.slice(0, 4).join(", ")}).`],
      originalFonts: original,
    },
  };
}

export function describeLayout(x: Extracted): string[] {
  const out: string[] = [];
  if (x.layout.grid) out.push(`CSS grid layouts (${x.layout.grid} rules${x.layout.gridTemplates[0] ? `, e.g. ${x.layout.gridTemplates[0].value}` : ""}).`);
  if (x.layout.flex) out.push(`Flex rows/columns (${x.layout.flex}).`);
  if (x.layout.absolute > 5) out.push("Layered, absolutely positioned compositions.");
  if (x.layout.clipPath) out.push("Clip-path shapes.");
  if (x.layout.backdropFilter) out.push("Frosted-glass panels (backdrop-filter).");
  if (x.shadows) out.push(`Soft shadows on ${x.shadows} components.`);
  if (x.structure.svg > 3) out.push(`Inline SVG graphics (${x.structure.svg}).`);
  if (x.layout.keyframes) out.push(`${x.layout.keyframes} keyframe animations.`);
  return out.slice(0, 8);
}

/** Heuristic insight (design patterns only). AI may replace summary/strengths/score when configured. */
export function heuristicInsight(x: Extracted) {
  const vocab = x.classVocabulary.map((c) => c.value);
  const COMPONENT_WORDS = ["card", "kpi", "stat", "metric", "timeline", "chart", "grid", "hero", "quote", "badge", "pill", "chip", "tag", "table", "step", "callout", "avatar", "logo", "footer", "header", "nav", "progress", "bento", "tile", "panel", "split", "column", "gallery", "icon", "divider", "legend", "number", "cover", "agenda", "section"];
  const components = COMPONENT_WORDS.filter((w) => vocab.some((v) => v.includes(w))).slice(0, 12);
  const palette = x.colors.all.slice(0, 6).map((c) => c.value);
  let score = 50;
  if (x.cssVars.length >= 5) score += 10;
  if (x.typeScale.length >= 4 && x.typeScale.length <= 12) score += 8;
  if (x.colors.all.length > 0 && x.colors.all.length <= 14) score += 8; else if (x.colors.all.length > 30) score -= 8;
  if (x.fonts.families.length >= 1 && x.fonts.families.length <= 3) score += 8; else if (x.fonts.families.length > 4) score -= 6;
  if (x.layout.grid + x.layout.flex > 3) score += 6;
  if (x.radius.length && x.radius.length <= 4) score += 4;
  if (x.structure.svg > 2) score += 4;
  if (x.layout.keyframes > 0 && x.layout.keyframes <= 8) score += 2;
  score = Math.max(0, Math.min(100, score));
  const strengths: string[] = [];
  if (x.cssVars.length >= 5) strengths.push(`Tokenized with ${x.cssVars.length} CSS custom properties.`);
  if (x.fonts.families.length && x.fonts.families.length <= 3) strengths.push(`Disciplined type: ${x.fonts.families.map((f) => f.value).slice(0, 3).join(" + ")}.`);
  if (x.colors.all.length && x.colors.all.length <= 14) strengths.push(`Tight palette of ${x.colors.all.length} colors.`);
  if (x.typeScale.length >= 4) strengths.push(`Clear type scale (${x.typeScale.slice(0, 5).map((s) => s.px).join(" / ")} px).`);
  if (x.structure.svg > 2) strengths.push("Custom SVG visuals instead of stock images.");
  return {
    summary: `${isDark(x.colors.background[0]?.value ?? "#ffffff") ? "Dark" : "Light"} deck, ${x.structure.sections || x.structure.slides} sections, ${x.fonts.families.length} font families, ${x.colors.all.length} colors.`,
    strengths, components, layoutPatterns: describeLayout(x), qualityScore: score, palette,
    fonts: [...new Set([...x.fonts.families.map((f) => f.value), ...x.fonts.googleFonts])].slice(0, 6),
  };
}
