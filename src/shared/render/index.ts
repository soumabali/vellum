import type { PresentationDocument, Slide } from "../document";
import { isDark, type DesignTokens } from "../tokens";
import motionRegistry from "../registry/motion.json";
import { deckCss } from "./css";
import { LAYOUT_RENDERERS, type RenderAssets, type SlideCtx } from "./layouts";
import { renderFreeform } from "./freeform";
import { gridMetrics, type Block } from "../freeform";
import { esc, plain, safeUrl } from "./util";
import { viewerScript } from "./viewer";
import { withAutoIcons } from "../autoicon";

export type { RenderAssets, ResolvedIcon } from "./layouts";
export type MotionConfig = { in: Record<string, string | number>[]; out: Record<string, string | number>[]; enter?: string };

/** Icons the renderer itself uses (trend arrows, checks, CTA arrow...). */
export const BUILTIN_ICON_REFS = ["trend-up", "trend-down", "minus", "check-circle", "x-circle", "circle", "arrow-right", "sparkle"];

/** Every asset reference in a document; the server resolves these before rendering. */
export function collectAssetRefs(source: PresentationDocument): string[] {
  const doc = withAutoIcons(source);
  const refs = new Set<string>(BUILTIN_ICON_REFS);
  for (const s of doc.slides) {
    s.bullets?.forEach((b) => b.icon && refs.add(b.icon));
    s.columns?.forEach((c) => c.icon && refs.add(c.icon));
    s.stats?.forEach((st) => st.icon && refs.add(st.icon));
    if (s.media?.icon) refs.add(s.media.icon);
    const walk = (blocks: Block[] | undefined) => blocks?.forEach((b) => {
      if (b.icon) refs.add(b.icon);
      b.items?.forEach((it) => it.icon && refs.add(it.icon));
      walk(b.blocks as Block[] | undefined);
    });
    walk(s.blocks);
  }
  return [...refs];
}

export interface RenderOptions {
  mode: "preview" | "publish";
  start?: number; // initial slide index (preview keeps position across re-renders)
  assetBase?: string; // prefix for /fonts and /vendor URLs (empty = same origin)
  motion?: Record<string, MotionConfig>; // registry override from DB
}

/** Without JS the viewer never runs, so show every slide, stacked, at a stepped scale. */
const NOSCRIPT_CSS = `html,body{height:auto;overflow:auto}.viewport{position:static;overflow:visible}.stage{position:static;transform:none;width:auto;height:auto;overflow:visible;box-shadow:none;background:none}
.slide{position:relative;visibility:visible;width:1920px;height:1080px;margin:0 auto 20px;zoom:1}.progress{display:none}
@media (max-width:1919px){.slide{zoom:.8}}@media (max-width:1599px){.slide{zoom:.64}}@media (max-width:1279px){.slide{zoom:.5}}@media (max-width:1023px){.slide{zoom:.38}}@media (max-width:767px){.slide{zoom:.3}}@media (max-width:599px){.slide{zoom:.2}}`;

const defaultMotion = Object.fromEntries(motionRegistry.map((m) => [m.id, m.config]));

function slideBg(s: Slide, t: DesignTokens) {
  if (s.background === "image") return safeUrl(s.backgroundImage) ? "image" : "default";
  if (s.background && s.background !== "default") return s.background;
  if (t.background.accentSlides && (s.layout === "section" || s.layout === "closing")) return "accent";
  return "default";
}

export function renderDeck(source: PresentationDocument, t: DesignTokens, assets: RenderAssets, opts: RenderOptions): string {
  const doc = withAutoIcons(source);
  const base = opts.assetBase ?? "";
  let sectionNo = 0;
  const total = doc.slides.length;
  const slidesHtml = doc.slides.map((s, index) => {
    if (s.layout === "section") sectionNo++;
    const presetId = s.transition ?? t.motion.transition;
    const enter = (opts.motion ?? defaultMotion)[presetId]?.enter ?? "rise";
    const ctx: SlideCtx = { t, assets, index, total, sectionNo, enter };
    const render = s.layout === "freeform" ? renderFreeform : (LAYOUT_RENDERERS[s.layout] ?? LAYOUT_RENDERERS.content);
    const bg = slideBg(s, t);
    const bgHex = bg === "accent" ? t.colors.accent : bg === "inverse" ? t.colors.text : bg === "surface" ? t.colors.surface : t.colors.background;
    const showLogo = t.logo.placement === "all" || (t.logo.placement === "title_only" && (s.layout === "title" || s.layout === "closing"));
    const logoUrl = safeUrl(isDark(bgHex) ? (t.logo.lightUrl ?? t.logo.darkUrl) : (t.logo.darkUrl ?? t.logo.lightUrl));
    const logo = showLogo && logoUrl ? `<img class="logo ${t.logo.position}" src="${esc(logoUrl)}" alt="">` : "";
    const chromeOn = s.layout !== "title";
    const pn = t.chrome.pageNumbers && chromeOn ? `<div class="chrome pn"><b>${index + 1}</b> / ${total}</div>` : "";
    const foot = t.chrome.footerText && chromeOn && !(logo && t.logo.position === "bottom-left") ? `<div class="chrome foot">${esc(t.chrome.footerText)}</div>` : "";
    const media = s.layout === "image_text" && s.media?.side === "right" ? " media-right" : "";
    const aligned = ["title", "section", "quote", "closing"].includes(s.layout);
    const align = s.align ?? (s.layout === "closing" ? "center" : t.layout.align === "center" && aligned ? "center" : "left");
    const cls = [`slide`, `l-${s.layout}`, `bg-${bg}`, s.variant ? `v-${s.variant}` : "", media.trim(), aligned ? `align-${align}` : "", s.density ? `dn-${s.density}` : "", s.cards ? `cs-${s.cards}` : ""].filter(Boolean).join(" ");
    const gm = gridMetrics(t, s.density);
    const dens = { compact: 0.8, comfortable: 1, airy: 1.25 }[t.layout.density] * (s.density === "compact" ? 0.8 : s.density === "airy" ? 1.2 : 1);
    const style = s.density && s.density !== "comfortable" ? ` style="--m:${gm.m}px;--gap:${Math.round(40 * dens)}px"` : "";
    const bgLayer = bg === "image" ? `<div class="bgimg" style="background-image:url(&quot;${esc(safeUrl(s.backgroundImage))}&quot;)"></div><div class="scrim"></div>` : "";
    return `<section class="${cls}"${style} data-id="${esc(s.id)}"${s.transition ? ` data-transition="${esc(s.transition)}"` : ""} aria-roledescription="slide" aria-label="${index + 1} of ${total}">${bgLayer}${render(s, ctx)}${logo}${pn}${foot}</section>`;
  }).join("\n");

  const usesChartjs = t.charts.engine === "chartjs" && doc.slides.some((s) => s.chart || s.blocks?.some((b) => b.type === "chart" || b.blocks?.some((c) => c.type === "chart")));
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
<noscript><style>${NOSCRIPT_CSS}</style></noscript>
</head><body><div class="viewport"><main class="stage">${slidesHtml || empty}${t.chrome.progressBar ? '<div class="progress"></div>' : ""}</main></div>
<script type="application/json" id="vellum-config">${JSON.stringify(config).replace(/</g, "\\u003c")}</script>
${usesChartjs ? `<script src="${base}/vendor/chart.umd.min.js"></script>` : ""}${usesLottie ? `<script src="${base}/vendor/lottie_light.min.js"></script>` : ""}
<script>${viewerScript()}</script>
</body></html>`;
}
