import type { DesignTokens } from "../tokens";
import { isDark } from "../tokens";
import fonts from "../fonts.generated.json";
import { freeformCss } from "./freeform";

type FontEntry = { family: string; category: string; files: Record<string, string> };
const FONTS = fonts as Record<string, FontEntry>;

export const FONT_FAMILIES = Object.keys(FONTS);

function fontFace(family: string, base: string) {
  const f = FONTS[family];
  if (!f) return "";
  return Object.entries(f.files)
    .map(([k, url]) => {
      const italic = k.endsWith("i");
      const w = parseInt(k, 10);
      return `@font-face{font-family:"${family}";src:url("${base}${url}") format("woff2");font-weight:${w};font-style:${italic ? "italic" : "normal"};font-display:swap}`;
    })
    .join("");
}
const stack = (family: string) => {
  const cat = FONTS[family]?.category;
  const fb = cat === "serif" ? "Georgia, 'Times New Roman', serif" : cat === "mono" ? "ui-monospace, monospace" : "system-ui, -apple-system, 'Segoe UI', sans-serif";
  return `"${family}", ${fb}`;
};

export function deckCss(t: DesignTokens, assetBase = ""): string {
  const ty = t.typography;
  const s = (n: number) => +(ty.baseSize * ty.scale ** n).toFixed(1);
  const dens = { compact: 0.8, comfortable: 1, airy: 1.25 }[t.layout.density];
  const dark = isDark(t.colors.background);
  const accentDark = isDark(t.colors.accent);
  const c = t.colors;
  const chart = [0, 1, 2, 3, 4, 5].map((i) => `--c${i + 1}:${c.chart[i % c.chart.length]};`).join("");
  const tex = {
    none: "none",
    glow: `radial-gradient(1100px 700px at 88% -10%, color-mix(in srgb, var(--accent) 22%, transparent), transparent 60%), radial-gradient(900px 600px at -10% 110%, color-mix(in srgb, var(--c2) 14%, transparent), transparent 60%)`,
    dots: `radial-gradient(color-mix(in srgb, var(--text) 14%, transparent) 1.6px, transparent 1.8px) 0 0/34px 34px`,
    grid: `linear-gradient(color-mix(in srgb, var(--text) 7%, transparent) 1px, transparent 1px) 0 0/80px 80px, linear-gradient(90deg, color-mix(in srgb, var(--text) 7%, transparent) 1px, transparent 1px) 0 0/80px 80px`,
    grain: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='240' height='240'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 ${dark ? ".09" : ".07"} 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")`,
  };
  const texture = tex[t.background.texture];

  return `${fontFace(ty.headingFont, assetBase)}${ty.bodyFont !== ty.headingFont ? fontFace(ty.bodyFont, assetBase) : ""}
:root{--ink:${c.text};--paper:${c.background};--k-accent:${c.accent};--bg:${c.background};--bg-solid:${c.background};--surface:${c.surface};--text:${c.text};--muted:${c.muted};--accent:${c.accent};--accent-ink:${c.accentContrast};${chart}
--font-h:${stack(ty.headingFont)};--font-b:${stack(ty.bodyFont)};--wh:${ty.headingWeight};--wb:${ty.bodyWeight};--track:${ty.headingTracking}em;
--fs-xs:${s(-1.6)}px;--fs-s:${s(-1)}px;--fs-b:${s(0)}px;--fs-l:${s(1)}px;--fs-h3:${s(2)}px;--fs-h2:${s(3)}px;--fs-h1:${s(4)}px;--fs-d:${s(5)}px;--fs-mega:${s(6.4)}px;
--m:${t.layout.margin}px;--r:${t.layout.radius}px;--ir:${t.images.radius}px;--gap:${Math.round(40 * dens)}px;--dur:${t.motion.duration}ms;
--line:color-mix(in srgb, var(--text) 14%, transparent);--soft:color-mix(in srgb, var(--accent) 14%, transparent);--card:color-mix(in srgb, var(--surface) ${dark ? 88 : 100}%, transparent);
--logo-h:${t.logo.height}px;--ease:cubic-bezier(.2,.75,.15,1)}
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;background:${dark ? "#050505" : "#d9d6d0"};overflow:hidden}
body{font-family:var(--font-b);color:var(--text);-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
.viewport{position:fixed;inset:0;overflow:hidden}
.stage{position:absolute;left:50%;top:50%;width:1920px;height:1080px;transform-origin:center center;transform:translate(-50%,-50%) scale(.5);overflow:hidden;background:var(--bg);box-shadow:0 30px 120px rgba(0,0,0,.35)}
.slide{position:absolute;inset:0;background:var(--bg);color:var(--text);visibility:hidden;overflow:hidden;font-size:var(--fs-b);font-weight:var(--wb);line-height:1.45;--tex:${texture}}
.slide::before{content:"";position:absolute;inset:0;background:var(--tex);pointer-events:none;${t.background.texture === "grid" ? "mask-image:radial-gradient(ellipse at 70% 30%,#000 10%,transparent 75%);" : ""}}
.slide.is-active,.slide.is-leaving{visibility:visible}
.slide.is-leaving{z-index:1}.slide.is-active{z-index:2}
.slide.bg-surface{background:var(--surface)}
.slide.bg-accent{--bg-solid:var(--accent);background:var(--accent);--text:var(--accent-ink);--muted:color-mix(in srgb, var(--accent-ink) 72%, transparent);--line:color-mix(in srgb, var(--accent-ink) 22%, transparent);--soft:color-mix(in srgb, var(--accent-ink) 12%, transparent);--hl:var(--accent-ink);--card:color-mix(in srgb, var(--accent-ink) 8%, transparent)}
.slide.bg-inverse{--bg-solid:${c.text};background:${c.text};--text:${c.background};--muted:color-mix(in srgb, ${c.background} 70%, transparent);--line:color-mix(in srgb, ${c.background} 18%, transparent);--card:color-mix(in srgb, ${c.background} 8%, transparent);--soft:color-mix(in srgb, var(--accent) 22%, transparent);--surface:color-mix(in srgb, ${c.background} 10%, ${c.text})}
.slide.bg-gradient{background:linear-gradient(135deg,var(--bg) 0%,color-mix(in srgb,var(--accent) 24%,var(--bg)) 130%)}
.slide.bg-aurora{background:radial-gradient(900px 640px at 12% 8%,color-mix(in srgb,var(--accent) 34%,transparent),transparent 62%),radial-gradient(800px 600px at 92% 18%,color-mix(in srgb,var(--c2) 30%,transparent),transparent 60%),radial-gradient(1000px 700px at 60% 112%,color-mix(in srgb,var(--c3) 28%,transparent),transparent 62%),var(--bg)}
.slide.bg-dots{--tex:${tex.dots}}
.slide.bg-grid{--tex:${tex.grid}}
.slide.bg-grid::before{mask-image:radial-gradient(ellipse at 70% 30%,#000 10%,transparent 75%)}
.slide.bg-image{background:var(--bg)}
.bgimg{position:absolute;inset:0;background-size:cover;background-position:center;${t.images.grayscale ? "filter:grayscale(1);" : ""}}
.scrim{position:absolute;inset:0;background:linear-gradient(90deg,color-mix(in srgb,var(--bg-solid) 92%,transparent) 0%,color-mix(in srgb,var(--bg-solid) 70%,transparent) 48%,color-mix(in srgb,var(--bg-solid) 38%,transparent) 100%)}
.frame{position:absolute;inset:0;padding:var(--m);display:flex;flex-direction:column}
h1,h2,h3,.h{font-family:var(--font-h);font-weight:var(--wh);letter-spacing:var(--track);line-height:1.04;${ty.headingCase === "uppercase" ? "text-transform:uppercase;" : ""}text-wrap:balance}
p,li{text-wrap:pretty}
.hl{font-style:${FONTS[ty.headingFont]?.category === "serif" ? "italic" : "normal"};color:var(--hl, var(--accent))}
strong{font-weight:700}
.eyebrow{display:inline-flex;align-items:center;gap:14px;font-size:var(--fs-xs);font-weight:600;letter-spacing:.16em;text-transform:uppercase;color:var(--muted);margin-bottom:calc(var(--gap) * .8)}
.eyebrow::before{content:"";width:14px;height:14px;border-radius:50%;background:var(--hl, var(--accent));box-shadow:0 0 0 6px var(--soft)}
.lead{font-size:var(--fs-l);color:var(--muted);line-height:1.38;max-width:32ch}
.muted{color:var(--muted)}
.ic{width:1em;height:1em;display:inline-block;vertical-align:middle;flex:none}
.ic.stroke{fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.chip{width:84px;height:84px;border-radius:calc(var(--r) * .9 + 4px);display:grid;place-items:center;background:var(--soft);color:var(--hl, var(--accent));font-size:44px;flex:none}
.lottie{display:inline-block;width:1em;height:1em}
.lottie svg path{stroke:currentColor}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:calc(var(--gap) * 1.15)}
/* chrome */
.chrome{position:absolute;z-index:5;pointer-events:none;font-size:var(--fs-xs);color:var(--muted);letter-spacing:.04em}
.pn{right:var(--m);bottom:calc(var(--m) * .45);font-variant-numeric:tabular-nums}
.pn b{color:var(--text);font-weight:600}
.foot{left:var(--m);bottom:calc(var(--m) * .45)}
.logo{position:absolute;z-index:5;height:var(--logo-h);width:auto}
.logo.top-left{left:var(--m);top:calc(var(--m) * .5)}.logo.top-right{right:var(--m);top:calc(var(--m) * .5)}
.logo.bottom-left{left:var(--m);bottom:calc(var(--m) * .4)}.logo.bottom-right{right:var(--m);bottom:calc(var(--m) * .4)}
.progress{position:absolute;left:0;bottom:0;height:6px;background:var(--accent);z-index:10;transition:width .5s var(--ease)}
/* entrance animations (CSS, triggered when a slide becomes active) */
@keyframes enter{from{opacity:0;transform:translateY(28px)}to{opacity:1;transform:none}}
@keyframes grow{from{transform:scaleY(0)}to{transform:none}}
@keyframes growx{from{transform:scaleX(0)}to{transform:none}}
@keyframes draw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
@keyframes pop{from{opacity:0;transform:scale(.4)}to{opacity:1;transform:none}}
@keyframes fadein{from{opacity:0}to{opacity:1}}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes arc{from{stroke-dasharray:0 var(--circ)}}
.is-active .a{animation:enter calc(var(--dur) * 1.1) var(--ease) both;animation-delay:calc(var(--d, 0) * ${t.motion.stagger ? 90 : 0}ms + 140ms)}
@keyframes fromleft{from{opacity:0;transform:translateX(-56px)}to{opacity:1;transform:none}}
@keyframes fromright{from{opacity:0;transform:translateX(56px)}to{opacity:1;transform:none}}
@keyframes zoomin{from{opacity:0;transform:scale(.88)}to{opacity:1;transform:none}}
.is-active .a.e-fade{animation-name:fadein}.is-active .a.e-zoom{animation-name:zoomin}.is-active .a.e-left{animation-name:fromleft}.is-active .a.e-right{animation-name:fromright}
.chart .bar{transform-box:fill-box;transform-origin:50% 100%}
.chart .bar.h{transform-origin:0 50%}
.is-active .chart .bar{animation:grow 1s var(--ease) both;animation-delay:calc(var(--i) * 70ms + 380ms)}
.is-active .chart .bar.h{animation-name:growx}
.is-active .chart .val,.is-active .chart .dot{animation:fadein .6s ease both;animation-delay:calc(var(--i) * 70ms + 900ms)}
.chart .line{fill:none;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:1 1}
.is-active .chart .line{animation:draw 1.6s var(--ease) both;animation-delay:.35s}
.is-active .chart .area{animation:fadein 1.2s ease both;animation-delay:1s}
.is-active .chart .arc{animation:arc 1.2s var(--ease) both;animation-delay:calc(var(--i) * 120ms + 300ms)}
.chart{width:100%;height:auto;overflow:visible;font-family:var(--font-b)}
.chart .gl{stroke:var(--line);stroke-width:1.5;stroke-dasharray:4 8}.chart .gl.base{stroke-dasharray:none;stroke-width:2}
.chart .ax{fill:var(--muted);font-size:22px}.chart .lab{fill:var(--muted);font-size:24px;font-weight:500}
.chart .val{fill:var(--text);font-size:26px;font-weight:700}.chart .val.dim{fill:var(--muted);font-weight:500}.chart .val.strong{font-size:32px}
.chart .track{fill:var(--line);opacity:.5}
.legend{display:flex;gap:32px;margin-top:20px;font-size:var(--fs-xs);color:var(--muted)}
.legend i,.donut-legend i{display:inline-block;width:18px;height:18px;border-radius:5px;margin-right:12px;vertical-align:-2px}
.donut-wrap{display:flex;align-items:center;gap:64px}
.donut-v{font-family:var(--font-h);font-size:96px;font-weight:var(--wh);fill:var(--text)}.donut-l{fill:var(--muted);font-size:26px}
.donut-legend{list-style:none;display:grid;gap:22px;font-size:var(--fs-s);min-width:360px}
.donut-legend li{display:flex;align-items:center;gap:6px;border-bottom:1px solid var(--line);padding-bottom:16px}
.donut-legend span{flex:1}.donut-legend b{font-variant-numeric:tabular-nums}
@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation:none !important;transition:none !important}}
@media print{html,body{overflow:visible;height:auto;background:#fff}.viewport{position:static;display:block}.stage{position:static;transform:none !important;box-shadow:none;width:1920px;height:auto;overflow:visible;background:none}
.slide{position:relative;visibility:visible;width:1920px;height:1080px;break-after:page}.slide .a{animation:none}.progress{display:none}@page{size:1920px 1080px;margin:0}}
${layoutCss(accentDark)}${freeformCss(t)}`;
}

function layoutCss(_accentDark: boolean) {
  return `
/* title */
.l-title .frame{justify-content:center}
.l-title h1{font-size:var(--fs-d);max-width:13.5ch}
.l-title .lead{margin-top:calc(var(--gap) * 1.1);max-width:36ch}
.l-title .byline{position:absolute;left:var(--m);bottom:calc(var(--m) * .9);display:flex;gap:18px;align-items:center;font-size:var(--fs-s);color:var(--muted)}
.l-title .byline::before{content:"";width:56px;height:2px;background:var(--accent)}
.orbit{position:absolute;right:-180px;top:50%;width:980px;height:980px;margin-top:-490px;pointer-events:none}
.orbit circle{fill:none;stroke:var(--line);stroke-width:2}
.orbit .o1{stroke:color-mix(in srgb, var(--accent) 55%, transparent);stroke-width:3;stroke-dasharray:4 14}
.orbit .rot{transform-origin:490px 490px;animation:spin 60s linear infinite}
.orbit .rot2{transform-origin:490px 490px;animation:spin 90s linear infinite reverse}
.orbit .dot1{fill:var(--accent);stroke:none}.orbit .dot2{fill:var(--c2);stroke:none}.orbit .dot3{fill:var(--c3);stroke:none}
.orbit .core{fill:color-mix(in srgb, var(--accent) 16%, transparent);stroke:none}
.orbit-icon{position:absolute;right:310px;top:50%;transform:translateY(-50%);font-size:200px;color:var(--accent)}
/* section */
.l-section .frame{justify-content:flex-end;padding-bottom:calc(var(--m) * 1.3)}
.l-section .num{position:absolute;right:calc(var(--m) * .6);top:calc(var(--m) * .1);font-family:var(--font-h);font-weight:var(--wh);font-size:520px;line-height:1;letter-spacing:-.06em;color:transparent;-webkit-text-stroke:3px color-mix(in srgb, var(--text) 30%, transparent)}
.l-section h2{font-size:var(--fs-d);max-width:14ch}
.l-section .lead{margin-top:var(--gap)}
.l-section .rule{width:160px;height:8px;background:var(--hl, var(--accent));border-radius:4px;margin-bottom:calc(var(--gap) * 1.2)}
/* content */
.l-content .frame{display:grid;grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);gap:calc(var(--gap) * 2.6);align-items:center}
.l-content .frame.solo{grid-template-columns:1fr;max-width:1500px}
.l-content h2{font-size:var(--fs-h1)}
.l-content .lead{margin-top:var(--gap)}
.blist{list-style:none;display:flex;flex-direction:column}
.blist li{display:flex;gap:30px;align-items:flex-start;padding:calc(var(--gap) * .62) 0;border-top:1px solid var(--line)}
.blist li:last-child{border-bottom:1px solid var(--line)}
.blist .t{font-size:var(--fs-l);font-weight:600;line-height:1.2;letter-spacing:-.01em}
.blist .dt{color:var(--muted);font-size:var(--fs-s);margin-top:8px;line-height:1.4}
.blist .chip{width:72px;height:72px;font-size:38px}
.blist .n{font-family:var(--font-h);font-size:var(--fs-l);color:var(--accent);min-width:64px;font-variant-numeric:tabular-nums;line-height:1.2}
.blist.dense li{padding:calc(var(--gap) * .45) 0}.blist.dense .t{font-size:var(--fs-b)}
/* columns */
.l-two_column .head{display:flex;justify-content:space-between;align-items:flex-end;gap:var(--gap);margin-bottom:calc(var(--gap) * 1.6)}
.l-two_column h2{font-size:var(--fs-h1);max-width:16ch}
.l-two_column .head .lead{max-width:30ch;font-size:var(--fs-b)}
.cols{display:grid;gap:var(--gap);flex:1;align-items:stretch}
.cols .card{display:flex;flex-direction:column;gap:22px;position:relative;overflow:hidden}
.cols .card .k{position:absolute;right:28px;top:20px;font-family:var(--font-h);font-size:var(--fs-h2);color:color-mix(in srgb, var(--text) 12%, transparent);font-weight:var(--wh)}
.cols h3{font-size:var(--fs-h3);line-height:1.1;margin-top:auto;padding-top:calc(var(--gap) * .8)}
.cols p{color:var(--muted);font-size:var(--fs-s)}
.cols ul{list-style:none;display:grid;gap:10px;font-size:var(--fs-s)}
.cols ul li::before{content:"";display:inline-block;width:10px;height:10px;border-radius:50%;background:var(--accent);margin-right:14px;vertical-align:2px}
/* image + text */
.l-image_text .frame{display:grid;grid-template-columns:1fr 1fr;gap:calc(var(--gap) * 2.4);align-items:center}
.l-image_text.media-right .media{order:2}
.l-image_text .media{position:relative;height:calc(1080px - var(--m) * 2);border-radius:var(--ir);overflow:hidden;background:var(--surface)}
.l-image_text .media img{width:100%;height:100%;object-fit:cover;display:block;${""}}
.l-image_text .media.gray img{filter:grayscale(1) contrast(1.05)}
.l-image_text .media.ov-gradient::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,transparent 45%,color-mix(in srgb, var(--bg-solid) 75%, transparent))}
.l-image_text .media.ov-tint::after{content:"";position:absolute;inset:0;background:var(--accent);mix-blend-mode:multiply;opacity:.35}
.l-image_text .media figcaption{position:absolute;left:36px;bottom:30px;right:36px;z-index:2;font-size:var(--fs-xs);color:var(--text);opacity:.85}
.panel{display:grid;place-items:center;background:radial-gradient(circle at 30% 20%, color-mix(in srgb, var(--accent) 30%, transparent), transparent 55%),radial-gradient(circle at 80% 90%, color-mix(in srgb, var(--c2) 26%, transparent), transparent 55%),var(--surface)}
.panel .rings{position:absolute;inset:0;width:100%;height:100%}
.panel .rings circle{fill:none;stroke:var(--line);stroke-width:2}
.panel .big{font-size:260px;color:var(--accent);position:relative;z-index:1;filter:drop-shadow(0 30px 60px color-mix(in srgb, var(--accent) 35%, transparent))}
.l-image_text h2{font-size:var(--fs-h1)}
.l-image_text .lead{margin-top:var(--gap);font-size:var(--fs-b);max-width:34ch}
.checks{list-style:none;margin-top:calc(var(--gap) * 1.2);display:grid;gap:22px;font-size:var(--fs-b)}
.checks li{display:flex;gap:20px;align-items:flex-start}
.checks .ic{color:var(--accent);font-size:40px;margin-top:2px}
/* quote */
.l-quote .frame{justify-content:center;padding-left:calc(var(--m) * 1.6);padding-right:calc(var(--m) * 2)}
.l-quote .mark{position:absolute;left:calc(var(--m) * .55);top:calc(var(--m) * .2);font-family:var(--font-h);font-size:560px;line-height:1;color:var(--accent);opacity:.9}
.l-quote blockquote{font-family:var(--font-h);font-weight:var(--wh);font-size:var(--fs-h2);line-height:1.14;letter-spacing:var(--track);max-width:24ch;text-wrap:balance}
.l-quote .who{margin-top:calc(var(--gap) * 1.6);display:flex;align-items:center;gap:22px;font-size:var(--fs-b)}
.l-quote .who::before{content:"";width:72px;height:3px;background:var(--accent)}
.l-quote .who span{color:var(--muted)}
/* stats */
.l-stat h2{font-size:var(--fs-h1);max-width:18ch}
.l-stat .lead{margin-top:calc(var(--gap) * .7);font-size:var(--fs-b);max-width:46ch}
.stats{display:grid;gap:var(--gap);margin-top:auto}
.stat{position:relative;padding:calc(var(--gap) * 1.1) calc(var(--gap) * 1.1) calc(var(--gap) * 1.2);border-radius:var(--r);background:var(--card);border:1px solid var(--line);overflow:hidden}
.stat::before{content:"";position:absolute;left:0;top:0;height:6px;width:100%;background:var(--sc, var(--accent));transform-origin:0 50%}
.is-active .stat::before{animation:growx 1.1s var(--ease) both;animation-delay:calc(var(--d) * 90ms + 300ms)}
.stat .v{font-family:var(--font-h);font-weight:var(--wh);font-size:var(--fs-d);line-height:1;letter-spacing:-.03em;color:var(--sc, var(--accent));font-variant-numeric:tabular-nums;white-space:nowrap}
.stat .lb{margin-top:22px;font-size:var(--fs-b);font-weight:600;line-height:1.25}
.stat .dt{margin-top:10px;font-size:var(--fs-s);color:var(--muted);line-height:1.4}
.stat .top{display:flex;justify-content:space-between;align-items:center;margin-bottom:26px;color:var(--muted);font-size:44px}
.trend{display:inline-flex;align-items:center;gap:8px;font-size:var(--fs-xs);font-weight:700;padding:8px 16px;border-radius:999px;background:var(--soft);color:var(--text)}
.trend.up{background:color-mix(in srgb, #2fbf71 20%, transparent)}.trend.down{background:color-mix(in srgb, #e5484d 20%, transparent)}
.stats.n3 .stat .v,.stats.n4 .stat .v{font-size:var(--fs-h1)}
.stats.one{grid-template-columns:1fr !important;margin-top:0}
.l-stat .hero{display:grid;grid-template-columns:1.1fr .9fr;gap:calc(var(--gap) * 2);align-items:center;height:100%}
.l-stat .hero .v{font-family:var(--font-h);font-weight:var(--wh);font-size:var(--fs-mega);line-height:.9;letter-spacing:-.05em;color:var(--accent)}
.l-stat .hero .lb{font-size:var(--fs-h3);font-family:var(--font-h);line-height:1.1;margin-top:20px}
/* chart */
.l-chart .frame{display:grid;grid-template-columns:minmax(0,.72fr) minmax(0,1.28fr);gap:calc(var(--gap) * 2);align-items:center}
.l-chart h2{font-size:var(--fs-h2)}
.l-chart .lead{margin-top:var(--gap);font-size:var(--fs-b)}
.l-chart .notes{list-style:none;margin-top:calc(var(--gap) * 1.2);display:grid;gap:18px}
.l-chart .notes li{display:flex;gap:16px;font-size:var(--fs-s);line-height:1.35}
.l-chart .notes li::before{content:"";flex:none;width:12px;height:12px;margin-top:12px;border-radius:3px;background:var(--accent)}
.chart-card{padding:calc(var(--gap) * 1.1) calc(var(--gap) * 1.2) calc(var(--gap) * .9)}
.chart-card .cap{margin-top:16px;font-size:var(--fs-xs);color:var(--muted)}
.chart-card canvas{width:100% !important;height:560px !important}
/* comparison */
.l-comparison h2{font-size:var(--fs-h1);margin-bottom:calc(var(--gap) * 1.4);max-width:20ch}
.vs{display:grid;grid-template-columns:1fr 1fr;gap:calc(var(--gap) * 1.4);position:relative;flex:1}
.vs .card h3{font-size:var(--fs-h3);margin-bottom:calc(var(--gap) * .9);display:flex;align-items:center;gap:18px}
.vs .card ul{list-style:none;display:grid;gap:22px}
.vs .card li{display:flex;gap:18px;font-size:var(--fs-b);line-height:1.35}
.vs .card li .ic{font-size:36px;margin-top:2px;flex:none}
.vs .neg li .ic{color:var(--muted)}.vs .pos li .ic{color:var(--accent)}
.vs .pos{border-color:color-mix(in srgb, var(--accent) 55%, transparent);box-shadow:0 0 0 1px color-mix(in srgb, var(--accent) 30%, transparent),0 30px 80px -40px color-mix(in srgb, var(--accent) 50%, transparent)}
.vs .badge{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:96px;height:96px;border-radius:50%;background:var(--bg-solid);border:1px solid var(--line);display:grid;place-items:center;font-family:var(--font-h);font-size:var(--fs-s);font-weight:700;z-index:2}
.verdict{margin-top:calc(var(--gap) * 1.1);display:flex;gap:20px;align-items:center;font-size:var(--fs-b);font-weight:600;padding:24px 32px;border-radius:var(--r);background:var(--soft)}
.verdict .ic{color:var(--accent);font-size:40px}
/* timeline */
.l-timeline h2{font-size:var(--fs-h1);max-width:18ch}
.tl{position:relative;display:grid;gap:var(--gap);margin:auto 0;padding-top:80px}
.tl::before{content:"";position:absolute;left:0;right:0;top:28px;height:3px;background:linear-gradient(90deg,var(--accent),var(--c2));transform-origin:0 50%}
.is-active .tl::before{animation:growx 1.4s var(--ease) both;animation-delay:.3s}
.tl .step{position:relative}
.tl .node{position:absolute;top:-80px;left:0;width:60px;height:60px;border-radius:50%;background:var(--bg-solid);border:3px solid var(--accent);display:grid;place-items:center;color:var(--accent);font-size:28px}
.is-active .tl .node{animation:pop .6s var(--ease) both;animation-delay:calc(var(--d) * 160ms + 400ms)}
.tl .lbl{font-size:var(--fs-xs);letter-spacing:.14em;text-transform:uppercase;color:var(--accent);font-weight:700;margin-top:18px}
.tl .t{font-family:var(--font-h);font-size:var(--fs-l);font-weight:var(--wh);margin-top:10px;line-height:1.12;letter-spacing:var(--track)}
.tl .dt{font-size:var(--fs-s);color:var(--muted);margin-top:12px;line-height:1.4}
/* closing */
.l-closing .frame{justify-content:center;align-items:center;text-align:center}
.l-closing h2{font-size:var(--fs-d);max-width:15ch}
.l-closing .lead{margin:calc(var(--gap) * 1.1) auto 0;max-width:40ch}
.cta{margin-top:calc(var(--gap) * 1.6);display:inline-flex;align-items:center;gap:18px;padding:26px 44px;border-radius:999px;background:var(--hl, var(--accent));color:var(--bg-solid);font-weight:700;font-size:var(--fs-b);text-decoration:none}
.bg-accent .cta{background:var(--accent-ink);color:var(--accent)}
.l-closing .glow{position:absolute;left:50%;top:50%;width:1400px;height:1400px;margin:-700px 0 0 -700px;border-radius:50%;background:radial-gradient(circle, color-mix(in srgb, var(--text) 9%, transparent), transparent 60%);pointer-events:none}
.align-center .frame{align-items:center;text-align:center}
.align-center .lead{margin-left:auto;margin-right:auto}
.align-left .lead{margin-left:0;margin-right:0}
.l-closing.align-left .frame{align-items:flex-start;text-align:left}
.l-closing.align-left .lead{margin-left:0}
.l-title.align-center .frame{align-items:center;text-align:center}.l-title.align-center .orbit{right:50%;margin-right:-490px;opacity:.5}.l-title.align-center .orbit-icon{display:none}
.l-title.align-center .byline{left:0;right:0;justify-content:center}.l-title.align-center .byline::before{display:none}
.l-section.align-center .frame{align-items:center;text-align:center}.l-section.align-center .num{right:50%;margin-right:-260px;opacity:.55}
.l-quote.align-center .frame{align-items:center;text-align:center;padding-left:calc(var(--m) * 1.4)}.l-quote.align-center blockquote{margin-inline:auto}.l-quote.align-center .who{justify-content:center}.l-quote.align-center .who::before{display:none}.l-quote.align-center .mark{left:50%;margin-left:-140px;top:calc(var(--m) * 1.15);font-size:420px;opacity:.5}.l-quote.align-center blockquote{font-size:var(--fs-h1);max-width:22ch}
/* variants */
.v-plain.l-title .orbit,.v-plain.l-title .orbit-icon,.v-split.l-title .orbit,.v-split.l-title .orbit-icon{display:none}
.v-plain.l-title h1{font-size:calc(var(--fs-d) * 1.18);max-width:14ch}
.v-plain.l-title .frame::before{content:"";width:120px;height:8px;border-radius:4px;background:var(--accent);margin-bottom:calc(var(--gap) * 1.3)}
.v-plain.l-title.align-center .frame::before{margin-inline:auto}
.v-split.l-title .frame{width:56%;right:auto}
.v-split.l-title h1{font-size:var(--fs-h1);max-width:14ch}
.tpanel{position:absolute;right:0;top:0;bottom:0;width:44%;display:grid;place-items:center;overflow:hidden;background:radial-gradient(circle at 30% 20%,color-mix(in srgb,var(--accent) 38%,transparent),transparent 58%),radial-gradient(circle at 85% 90%,color-mix(in srgb,var(--c2) 30%,transparent),transparent 58%),var(--surface)}
.tpanel .rings{position:absolute;inset:0;width:100%;height:100%}.tpanel .rings circle{fill:none;stroke:var(--line);stroke-width:2}
.tpanel .big{font-size:300px;color:var(--accent);position:relative;filter:drop-shadow(0 30px 60px color-mix(in srgb,var(--accent) 35%,transparent))}
.cards-v .head{display:flex;justify-content:space-between;align-items:flex-end;gap:var(--gap);margin-bottom:calc(var(--gap) * 1.4)}
.l-content.cards-v h2,.l-content .cards-v h2{max-width:18ch}
.l-content .frame.cards-v{display:flex;flex-direction:column;align-items:stretch}
.l-content .cards-v .head .lead{margin:0;max-width:30ch;font-size:var(--fs-b)}
.l-content .frame.cards-v{height:100%;min-height:0}
.bcards{display:grid;gap:var(--gap);flex:1;min-height:0;grid-auto-rows:minmax(0,1fr);align-content:stretch}
.bcards.n5 .card,.bcards.n6 .card{flex-direction:row;align-items:center;gap:16px;justify-content:flex-start}.bcards.n5 .chip,.bcards.n6 .chip,.bcards.n5 .n,.bcards.n6 .n{margin:0;flex:none}.bcards .tx{display:flex;flex-direction:column;gap:inherit;min-width:0}.bcards.n5 .t,.bcards.n6 .t{font-size:var(--fs-b)}.bcards.n5 .dt,.bcards.n6 .dt{font-size:var(--fs-xs)}
.bcards .card{min-height:0}
.bcards .card{display:flex;flex-direction:column;gap:18px;justify-content:flex-end}
.bcards .card .chip{margin-bottom:auto}
.bcards .card .n{margin-bottom:auto;font-family:var(--font-h);font-size:var(--fs-h2);color:var(--accent);line-height:1}
.bcards .t{font-size:var(--fs-l);font-weight:600;line-height:1.15;letter-spacing:-.01em}
.bcards .dt{color:var(--muted);font-size:var(--fs-s);line-height:1.4}
.v-plain.l-two_column .cols .card{background:none;border:0;border-top:3px solid var(--accent);border-radius:0;padding-left:0;padding-right:calc(var(--gap) * .6)}
.v-plain.l-two_column .cols .card .k{right:0}
.v-filled.l-two_column .cols .card:first-child{background:var(--accent);border-color:transparent;--text:var(--accent-ink);--muted:color-mix(in srgb,var(--accent-ink) 74%,transparent);--hl:var(--accent-ink);--soft:color-mix(in srgb,var(--accent-ink) 16%,transparent);color:var(--accent-ink)}
.v-filled.l-two_column .cols .card:first-child .k{color:color-mix(in srgb,var(--accent-ink) 24%,transparent)}
.v-filled.l-two_column .cols .card:first-child li::before{background:var(--accent-ink)}
.v-full_bleed.l-image_text .frame{display:flex;align-items:center;justify-content:flex-start}
.v-full_bleed.l-image_text.media-right .frame{justify-content:flex-end}
.v-full_bleed.l-image_text .media{position:absolute;inset:0;height:auto;border-radius:0;z-index:0}
.v-full_bleed.l-image_text .frame>div:last-child{position:relative;z-index:2;width:46%;background:color-mix(in srgb,var(--bg-solid) 84%,transparent);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);padding:calc(var(--gap) * 1.4);border-radius:var(--r);border:1px solid var(--line)}
.v-full_bleed.l-image_text .frame>div:last-child h2{font-size:var(--fs-h2)}
.v-plain.l-stat .stat{background:none;border:0;border-radius:0;border-left:1px solid var(--line);padding-left:calc(var(--gap) * .9)}
.v-plain.l-stat .stat::before{width:56px;height:6px;border-radius:3px}
.v-wide.l-chart .frame{display:flex;flex-direction:column;align-items:stretch;gap:calc(var(--gap) * .9)}
.v-wide.l-chart h2{font-size:var(--fs-h1);max-width:26ch}
.v-wide.l-chart .lead{max-width:60ch;margin-top:calc(var(--gap) * .5)}
.v-wide.l-chart .notes{display:none}
.v-wide.l-chart .chart-card{flex:1;display:flex;flex-direction:column;justify-content:center}
.v-split.l-comparison .vs{position:absolute;left:0;right:0;top:0;bottom:0;margin:0;gap:0;z-index:0;order:0}
.v-split.l-comparison .eyebrow,.v-split.l-comparison h2,.v-split.l-comparison .verdict{position:relative;z-index:2;max-width:46%}
.v-split.l-comparison h2{font-size:var(--fs-h1);margin-bottom:var(--gap)}
.v-split.l-comparison .vs .card{border-radius:0;border:0;padding:var(--m);padding-top:calc(var(--m) + 400px);background:none;justify-content:flex-start;display:flex;flex-direction:column;box-shadow:none}
.v-split.l-comparison .vs .card h3{margin-bottom:calc(var(--gap) * .7)}
.v-split.l-comparison .vs .card:last-of-type{background:var(--ink);--text:var(--paper);--bg-solid:var(--ink);--muted:color-mix(in srgb,var(--paper) 70%,transparent);--line:color-mix(in srgb,var(--paper) 20%,transparent);color:var(--paper)}
.v-split.l-comparison .vs .card:last-of-type li .ic{color:var(--k-accent)}
.v-split.l-comparison .vs .badge{display:none}
.v-split.l-comparison .verdict{background:none;padding:0;margin:0;color:var(--muted);font-size:var(--fs-b)}
.v-split.l-comparison .pn{color:color-mix(in srgb,var(--paper) 60%,transparent)}.v-split.l-comparison .pn b{color:var(--paper)}
.v-vertical.l-timeline .frame{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);gap:calc(var(--gap) * 2.4);align-items:center}
.v-vertical.l-timeline .tl{grid-template-columns:1fr !important;padding-top:0;margin:0;gap:calc(var(--gap) * .9)}
.v-vertical.l-timeline .tl::before{left:30px;right:auto;top:30px;bottom:30px;width:3px;height:auto;background:linear-gradient(180deg,var(--accent),var(--c2));transform-origin:50% 0}
.v-vertical.l-timeline .step{padding-left:96px;min-height:60px}
.v-vertical.l-timeline .node{left:0;top:0}
.v-vertical.l-timeline .lbl{margin-top:2px}
/* card styles */
.cs-solid .card,.cs-solid .stat{background:var(--surface);border-color:transparent}
.cs-soft .card,.cs-soft .stat{background:var(--soft);border-color:transparent}
.cs-flat .card,.cs-flat .stat{background:none;border-color:transparent;padding-left:0;padding-right:0}
.cs-outline .card,.cs-outline .stat{background:none;border:1.5px solid var(--line)}
`;
}
