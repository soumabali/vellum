import { z } from "zod";
import { PresetsSchema, UsageSchema, pruneEmpty } from "./designKnobs";

const hex = z.string().regex(/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/, "Use a hex color like #1a2b3c");

export const TOKENS_VERSION = 1;

export const DesignTokensSchema = z.object({
  colors: z.object({
    background: hex,
    surface: hex,
    text: hex,
    muted: hex,
    accent: hex,
    accentContrast: hex,
    chart: z.array(hex).min(3).max(6),
  }),
  typography: z.object({
    headingFont: z.string().min(1),
    bodyFont: z.string().min(1),
    baseSize: z.number().min(20).max(44), // px on the 1920x1080 canvas
    scale: z.number().min(1.1).max(1.6), // modular type scale ratio
    headingWeight: z.number().int().min(300).max(900),
    bodyWeight: z.number().int().min(300).max(700),
    headingTracking: z.number().min(-0.08).max(0.1), // em
    headingCase: z.enum(["none", "uppercase"]),
  }),
  logo: z.object({
    lightUrl: z.string().nullable(), // logo meant for dark backgrounds
    darkUrl: z.string().nullable(), // logo meant for light backgrounds
    placement: z.enum(["none", "title_only", "all"]),
    position: z.enum(["top-left", "top-right", "bottom-left", "bottom-right"]),
    height: z.number().min(16).max(160),
  }),
  layout: z.object({
    aspect: z.literal("16:9"),
    margin: z.number().min(40).max(200),
    radius: z.number().min(0).max(48),
    density: z.enum(["compact", "comfortable", "airy"]),
    align: z.enum(["left", "center"]),
  }),
  motion: z.object({
    transition: z.string(), // motion preset id from the registry
    duration: z.number().min(0).max(2000),
    stagger: z.boolean(),
  }),
  icons: z.object({
    pack: z.string(), // "ph" | "lu" | any installed icon pack
    style: z.enum(["outline", "solid", "duotone"]),
  }),
  charts: z.object({
    engine: z.enum(["svg", "chartjs"]),
    style: z.enum(["minimal", "bold", "soft"]),
    gridlines: z.boolean(),
    showValues: z.boolean(),
  }),
  images: z.object({
    radius: z.number().min(0).max(64),
    overlay: z.enum(["none", "gradient", "tint"]),
    grayscale: z.boolean(),
  }),
  chrome: z.object({
    pageNumbers: z.boolean(),
    footerText: z.string().max(80),
    progressBar: z.boolean(),
  }),
  background: z.object({
    texture: z.enum(["none", "grain", "dots", "grid", "glow"]),
    accentSlides: z.boolean(), // section/closing slides use the accent color as background
  }),
  // Optional, design-system-owned (see designKnobs.ts). Absent = Vellum's house style, unchanged.
  usage: UsageSchema.optional(),
  presets: PresetsSchema.optional(),
});
export type DesignTokens = z.infer<typeof DesignTokensSchema>;

export const DEFAULT_TOKENS: DesignTokens = {
  colors: { background: "#0f0e0c", surface: "#1b1916", text: "#f4efe6", muted: "#a49c8e", accent: "#f2c14e", accentContrast: "#17130a", chart: ["#f2c14e", "#e8794a", "#7fb7a4", "#9d8fd6", "#d9d2c3"] },
  typography: { headingFont: "Fraunces", bodyFont: "Inter", baseSize: 30, scale: 1.333, headingWeight: 600, bodyWeight: 400, headingTracking: -0.02, headingCase: "none" },
  logo: { lightUrl: null, darkUrl: null, placement: "all", position: "top-left", height: 44 },
  layout: { aspect: "16:9", margin: 112, radius: 20, density: "comfortable", align: "left" },
  motion: { transition: "rise", duration: 650, stagger: true },
  icons: { pack: "ph", style: "duotone" },
  charts: { engine: "svg", style: "bold", gridlines: true, showValues: true },
  images: { radius: 20, overlay: "gradient", grayscale: false },
  chrome: { pageNumbers: true, footerText: "", progressBar: true },
  background: { texture: "glow", accentSlides: true },
};

type Preset = { name: string; description: string; tokens: DesignTokens };
const merge = (patch: DeepPartial<DesignTokens>): DesignTokens => deepMerge(DEFAULT_TOKENS, patch) as DesignTokens;

export const DESIGN_PRESETS: Preset[] = [
  { name: "Midnight Editorial", description: "Warm dark canvas, serif headlines, gold accent.", tokens: DEFAULT_TOKENS },
  {
    name: "Paper Studio",
    description: "Off-white paper, ink type, terracotta accent. Calm and premium.",
    tokens: merge({
      colors: { background: "#f6f1e9", surface: "#ffffff", text: "#1d1a16", muted: "#6f675c", accent: "#c4532d", accentContrast: "#fff8f2", chart: ["#c4532d", "#1d1a16", "#d9a441", "#6b8f71", "#b9ab97"] },
      typography: { headingFont: "Instrument Serif", bodyFont: "Manrope", headingWeight: 400, headingTracking: -0.01, scale: 1.4 },
      icons: { pack: "ph", style: "outline" },
      charts: { style: "minimal" },
      background: { texture: "grain", accentSlides: false },
      motion: { transition: "fade", duration: 700 },
    }),
  },
  {
    name: "Signal",
    description: "Electric tech look: deep navy, grotesk type, cyan + violet data colors.",
    tokens: merge({
      colors: { background: "#070b1a", surface: "#10172e", text: "#eef2ff", muted: "#8b95b8", accent: "#5ce1e6", accentContrast: "#04121a", chart: ["#5ce1e6", "#8b7bff", "#ff6bb5", "#ffd166", "#3ddc97", "#94a3c7"] },
      typography: { headingFont: "Space Grotesk", bodyFont: "Inter", headingWeight: 700, headingTracking: -0.035, scale: 1.3 },
      layout: { radius: 14, margin: 104 },
      icons: { pack: "lu", style: "outline" },
      charts: { style: "soft" },
      background: { texture: "grid", accentSlides: false },
      motion: { transition: "slide", duration: 600 },
    }),
  },
  {
    name: "Swiss Bold",
    description: "White, black and signal red. Big uppercase grotesk, strict grid.",
    tokens: merge({
      colors: { background: "#ffffff", surface: "#f2f2f0", text: "#0a0a0a", muted: "#5c5c5c", accent: "#e63323", accentContrast: "#ffffff", chart: ["#e63323", "#0a0a0a", "#8c8c8c", "#f2a33a", "#c9c9c9"] },
      typography: { headingFont: "Sora", bodyFont: "IBM Plex Sans", headingWeight: 800, headingTracking: -0.04, headingCase: "uppercase", scale: 1.38 },
      layout: { radius: 0, margin: 96, density: "compact" },
      icons: { pack: "ph", style: "solid" },
      charts: { style: "bold", gridlines: false },
      background: { texture: "none", accentSlides: true },
      motion: { transition: "wipe", duration: 550 },
    }),
  },
];

// ---------- helpers ----------
export type DeepPartial<T> = { [K in keyof T]?: T[K] extends (infer U)[] ? U[] : T[K] extends object | null ? DeepPartial<T[K]> : T[K] };

export function deepMerge(base: unknown, patch: unknown): unknown {
  if (patch === undefined) return base;
  if (Array.isArray(patch) || patch === null || typeof patch !== "object") return patch;
  const out: Record<string, unknown> = { ...(base && typeof base === "object" && !Array.isArray(base) ? (base as Record<string, unknown>) : {}) };
  for (const [k, v] of Object.entries(patch)) out[k] = deepMerge(out[k], v);
  return out;
}

/** Fill missing keys from defaults (older snapshots keep working when new tokens are added). */
export function normalizeTokens(input: unknown): DesignTokens {
  const merged = deepMerge(DEFAULT_TOKENS, input ?? {});
  const parsed = DesignTokensSchema.safeParse(merged);
  if (!parsed.success) return DEFAULT_TOKENS;
  const t = parsed.data;
  for (const k of ["usage", "presets"] as const) {
    if (!(k in t)) continue;
    const p = pruneEmpty(t[k]);
    if (p === undefined) delete t[k]; else (t as Record<string, unknown>)[k] = p;
  }
  return t;
}

export function luminance(hexColor: string): number {
  let h = hexColor.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const isDark = (hexColor: string) => luminance(hexColor) < 0.35;
