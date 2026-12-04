import type { PresentationDocument, Slide } from "../document";
import { isDark, type DesignTokens } from "../tokens";
import motionRegistry from "../registry/motion.json";
import { deckCss } from "./css";
import { LAYOUT_RENDERERS, type RenderAssets, type SlideCtx } from "./layouts";
import { esc, plain, safeUrl } from "./util";
import { viewerScript } from "./viewer";

export type { RenderAssets, ResolvedIcon } from "./layouts";
export type MotionConfig = { in: Record<string, string | number>[]; out: Record<string, string | number>[] };

/** Icons the renderer itself uses (trend arrows, checks, CTA arrow...). */
export const BUILTIN_ICON_REFS = ["trend-up", "trend-down", "minus", "check-circle", "x-circle", "circle", "arrow-right", "sparkle"];

/** Every asset reference in a document; the server resolves these before rendering. */
export function collectAssetRefs(doc: PresentationDocument): string[] {
  const refs = new Set<string>(BUILTIN_ICON_REFS);
  for (const s of doc.slides) {
    s.bullets?.forEach((b) => b.icon && refs.add(b.icon));
    s.columns?.forEach((c) => c.icon && refs.add(c.icon));
    s.stats?.forEach((st) => st.icon && refs.add(st.icon));
    if (s.media?.icon) refs.add(s.media.icon);
  }
  return [...refs];
}

export interface RenderOptions {
  mode: "preview" | "publish";
  start?: number; // initial slide index (preview keeps position across re-renders)
  assetBase?: string; // prefix for /fonts and /vendor URLs (empty = same origin)
  motion?: Record<string, MotionConfig>; // registry override from DB
}

const defaultMotion = Object.fromEntries(motionRegistry.map((m) => [m.id, m.config]));

function slideBg(s: Slide, t: DesignTokens) {
  if (s.background && s.background !== "default") return s.background;
  if (t.background.accentSlides && (s.layout === "section" || s.layout === "closing")) return "accent";
  return "default";
}

export function renderDeck(doc: PresentationDocument, t: DesignTokens, assets: RenderAssets, opts: RenderOptions): string {
  const base = opts.assetBase ?? "";
  let sectionNo = 0;
  const total = doc.slides.length;
  const slidesHtml = doc.slides.map((s, index) => {
    if (s.layout === "section") sectionNo++;
    const ctx: SlideCtx = { t, assets, index, total, sectionNo };
    const render = LAYOUT_RENDERERS[s.layout] ?? LAYOUT_RENDERERS.content;
    const bg = slideBg(s, t);
    const bgHex = bg === "accent" ? t.colors.accent : bg === "inverse" ? t.colors.text : bg === "surface" ? t.colors.surface : t.colors.background;
    const showLogo = t.logo.placement === "all" || (t.logo.placement === "title_only" && (s.layout === "title" || s.layout === "closing"));
    const logoUrl = safeUrl(isDark(bgHex) ? (t.logo.lightUrl ?? t.logo.darkUrl) : (t.logo.darkUrl ?? t.logo.lightUrl));
    const logo = showLogo && logoUrl ? `<img class="logo ${t.logo.position}" src="${esc(logoUrl)}" alt="">` : "";
    const chromeOn = s.layout !== "title";
    const pn = t.chrome.pageNumbers && chromeOn ? `<div class="chrome pn"><b>${index + 1}</b> / ${total}</div>` : "";
    const foot = t.chrome.footerText && chromeOn && !(logo && t.logo.position === "bottom-left") ? `<div class="chrome foot">${esc(t.chrome.footerText)}</div>` : "";
    const media = s.layout === "image_text" && s.media?.side === "right" ? " media-right" : "";
    const align = t.layout.align === "center" && ["content", "stat", "timeline", "two_column"].includes(s.layout) ? "" : "";
    return `<section class="slide l-${esc(s.layout)} bg-${bg}${media}${align}" data-id="${esc(s.id)}"${s.transition ? ` data-transition="${esc(s.transition)}"` : ""} aria-roledescription="slide" aria-label="${index + 1} of ${total}">${render(s, ctx)}${logo}${pn}${foot}</section>`;
  }).join("\n");

  const usesChartjs = t.charts.engine === "chartjs" && doc.slides.some((s) => s.chart);
  const lottie: Record<string, unknown> = {};
  for (const [id, data] of Object.entries(assets.animations)) if (slidesHtml.includes(`data-lottie="${id}"`)) lottie[id] = data;
  const usesLottie = Object.keys(lottie).length > 0;
  const config = { mode: opts.mode, start: opts.start ?? null, transition: t.motion.transition, duration: t.motion.duration, motion: opts.motion ?? defaultMotion, lottie };
  const empty = total === 0
    ? `<section class="slide is-active l-title" data-id="empty"><div class="frame" style="justify-content:center;align-items:center;text-align:center"><div class="eyebrow">Empty deck</div><h2 style="font-size:var(--fs-h1)">Describe your presentation in the chat</h2><p class="lead" style="margin:24px auto 0">Vellum will draft the slides with this design system.</p></div></section>`
    : "";

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive, nosnippet, noimageindex">
<meta name="googlebot" content="noindex, nofollow">
<title>${esc(plain(doc.title))}</title>
<style>${deckCss(t, base)}</style>
</head><body><div class="viewport"><main class="stage">${slidesHtml || empty}${t.chrome.progressBar ? '<div class="progress"></div>' : ""}</main></div>
<script type="application/json" id="vellum-config">${JSON.stringify(config).replace(/</g, "\\u003c")}</script>
${usesChartjs ? `<script src="${base}/vendor/chart.umd.min.js"></script>` : ""}${usesLottie ? `<script src="${base}/vendor/lottie_light.min.js"></script>` : ""}
<script>${viewerScript()}</script>
</body></html>`;
}
