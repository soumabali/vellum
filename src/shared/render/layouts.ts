import type { Slide } from "../document";
import type { DesignTokens } from "../tokens";
import { esc, rich, safeUrl } from "./util";
import { svgChart } from "./charts";

export interface ResolvedIcon {
  viewBox: string;
  mode: "fill" | "stroke";
  variants: { outline: string; solid?: string | null; duotone?: string | null };
}
export interface RenderAssets {
  icons: Record<string, ResolvedIcon>; // keyed by the reference used in the document
  animations: Record<string, unknown>; // lottie animationData keyed by asset id
}
export interface SlideCtx {
  t: DesignTokens;
  assets: RenderAssets;
  index: number;
  total: number;
  sectionNo: number;
  /** Default entrance style from the active motion preset (freeform blocks). */
  enter: string;
}

const FALLBACK = { viewBox: "0 0 256 256", mode: "fill" as const, variants: { outline: '<circle cx="128" cy="128" r="56"/>' } };

export function icon(ref: string | undefined, ctx: SlideCtx, cls = ""): string {
  if (!ref) return "";
  if (ref.startsWith("ua:") && ctx.assets.animations[ref]) return `<span class="lottie ${cls}" data-lottie="${esc(ref)}" aria-hidden="true"></span>`;
  const ic = ctx.assets.icons[ref] ?? FALLBACK;
  const body = ic.variants[ctx.t.icons.style] ?? ic.variants.outline;
  return `<svg class="ic ${ic.mode === "stroke" ? "stroke" : ""} ${cls}" viewBox="${ic.viewBox}" fill="${ic.mode === "stroke" ? "none" : "currentColor"}" aria-hidden="true">${body}</svg>`;
}

const eyebrow = (s: Slide, d = 0) => (s.eyebrow ? `<div class="eyebrow a" style="--d:${d}">${esc(s.eyebrow)}</div>` : "");
const lead = (txt: string | undefined, d: number, tag = "p") => (txt ? `<${tag} class="lead a" style="--d:${d}">${rich(txt)}</${tag}>` : "");
const grid = (n: number) => `grid-template-columns:repeat(${Math.max(1, n)},minmax(0,1fr))`;

/** Splits "42%" -> data for a JS count-up (prefix/number/suffix). */
export function countAttr(v: string) {
  const m = v.match(/^([^\d-]*)(-?\d[\d,]*\.?\d*)(.*)$/);
  if (!m) return "";
  const num = parseFloat(m[2].replace(/,/g, ""));
  if (!isFinite(num)) return "";
  const dec = (m[2].split(".")[1] ?? "").length;
  return ` data-count="${num}" data-dec="${dec}" data-pre="${esc(m[1])}" data-suf="${esc(m[3])}" data-sep="${m[2].includes(",") ? 1 : 0}"`;
}

export const LAYOUT_RENDERERS: Record<string, (s: Slide, ctx: SlideCtx) => string> = {
  title(s, ctx) {
    const orbit = `<svg class="orbit" viewBox="0 0 980 980" aria-hidden="true"><circle class="core" cx="490" cy="490" r="170"/><circle cx="490" cy="490" r="260"/><g class="rot"><circle class="o1" cx="490" cy="490" r="370"/><circle class="dot1" cx="860" cy="490" r="16"/></g><g class="rot2"><circle cx="490" cy="490" r="470"/><circle class="dot2" cx="490" cy="20" r="11"/><circle class="dot3" cx="157" cy="823" r="8"/></g></svg>`;
    const centerIcon = s.media?.icon ? `<div class="orbit-icon a" style="--d:2">${icon(s.media.icon, ctx)}</div>` : "";
    const panel = s.variant === "split"
      ? `<div class="tpanel a" style="--d:1"><svg class="rings" viewBox="0 0 800 1080" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><circle cx="400" cy="540" r="170"/><circle cx="400" cy="540" r="290"/><circle cx="400" cy="540" r="410"/><circle cx="400" cy="540" r="540"/></svg><div class="big">${icon(s.media?.icon ?? "sparkle", ctx)}</div></div>`
      : "";
    return `${orbit}${centerIcon}${panel}<div class="frame">${eyebrow(s)}<h1 class="a" style="--d:1">${rich(s.title)}</h1>${lead(s.subtitle, 2)}</div>${s.body ? `<div class="byline a" style="--d:3">${rich(s.body)}</div>` : ""}`;
  },
  section(s, ctx) {
    return `<div class="num" aria-hidden="true">${String(ctx.sectionNo).padStart(2, "0")}</div><div class="frame"><div class="rule a"></div>${eyebrow(s, 1)}<h2 class="a" style="--d:2">${rich(s.title)}</h2>${lead(s.subtitle, 3)}</div>`;
  },
  content(s, ctx) {
    const items = s.bullets ?? [];
    const dense = items.length > 4;
    const list = items.length
      ? `<ul class="blist${dense ? " dense" : ""}">${items.map((b, i) => `<li class="a" style="--d:${i + 2}">${b.icon ? `<span class="chip">${icon(b.icon, ctx)}</span>` : `<span class="n">${String(i + 1).padStart(2, "0")}</span>`}<div><div class="t">${rich(b.text)}</div>${b.detail ? `<div class="dt">${rich(b.detail)}</div>` : ""}</div></li>`).join("")}</ul>`
      : "";
    if (s.variant === "cards" && items.length) {
      const cols = items.length <= 3 ? items.length : items.length === 4 ? 2 : 3;
      const cards = `<div class="bcards n${items.length}" style="${grid(cols)}">${items.map((b, i) => `<div class="card a" style="--d:${i + 2}">${b.icon ? `<span class="chip">${icon(b.icon, ctx)}</span>` : `<span class="n">${String(i + 1).padStart(2, "0")}</span>`}<div class="tx"><div class="t">${rich(b.text)}</div>${b.detail ? `<div class="dt">${rich(b.detail)}</div>` : ""}</div></div>`).join("")}</div>`;
      return `<div class="frame cards-v"><div class="head"><div>${eyebrow(s)}<h2 class="a" style="--d:1">${rich(s.title)}</h2></div>${lead(s.body, 2)}</div>${cards}</div>`;
    }
    return `<div class="frame${items.length ? "" : " solo"}"><div>${eyebrow(s)}<h2 class="a" style="--d:1">${rich(s.title)}</h2>${lead(s.body, 2)}</div>${list}</div>`;
  },
  two_column(s, ctx) {
    const cols = s.columns ?? [];
    return `<div class="frame"><div class="head"><div>${eyebrow(s)}<h2 class="a" style="--d:1">${rich(s.title)}</h2></div>${lead(s.body, 2)}</div>
<div class="cols" style="${grid(cols.length)}">${cols.map((c, i) => `<div class="card a" style="--d:${i + 2}"><span class="k">${String(i + 1).padStart(2, "0")}</span>${c.icon ? `<span class="chip">${icon(c.icon, ctx)}</span>` : ""}<h3>${rich(c.title)}</h3>${c.body ? `<p>${rich(c.body)}</p>` : ""}${c.bullets?.length ? `<ul>${c.bullets.map((b) => `<li>${rich(b)}</li>`).join("")}</ul>` : ""}</div>`).join("")}</div></div>`;
  },
  image_text(s, ctx) {
    const url = safeUrl(s.media?.asset);
    const t = ctx.t.images;
    const media = url
      ? `<figure class="media a ov-${t.overlay}${t.grayscale ? " gray" : ""}"><img src="${esc(url)}" alt="${esc(s.media?.alt ?? "")}" loading="lazy">${s.media?.caption ? `<figcaption>${esc(s.media.caption)}</figcaption>` : ""}</figure>`
      : `<div class="media panel a"><svg class="rings" viewBox="0 0 800 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><circle cx="400" cy="450" r="160"/><circle cx="400" cy="450" r="260"/><circle cx="400" cy="450" r="360"/><circle cx="400" cy="450" r="470"/></svg><div class="big">${icon(s.media?.icon ?? "sparkle", ctx)}</div></div>`;
    const checks = s.bullets?.length ? `<ul class="checks">${s.bullets.map((b, i) => `<li class="a" style="--d:${i + 3}">${icon(b.icon ?? "check-circle", ctx)}<span>${rich(b.text)}${b.detail ? `<br><span class="muted">${rich(b.detail)}</span>` : ""}</span></li>`).join("")}</ul>` : "";
    return `<div class="frame">${media}<div>${eyebrow(s, 1)}<h2 class="a" style="--d:1">${rich(s.title)}</h2>${lead(s.body, 2)}${checks}</div></div>`;
  },
  quote(s) {
    const q = s.quote ?? { text: s.title ?? "" };
    return `<div class="mark a" aria-hidden="true">&ldquo;</div><div class="frame">${eyebrow(s)}<blockquote class="a" style="--d:1">${rich(q.text)}</blockquote>${q.author ? `<div class="who a" style="--d:2"><b>${esc(q.author)}</b>${q.role ? `<span>${esc(q.role)}</span>` : ""}</div>` : ""}</div>`;
  },
  stat(s, ctx) {
    const stats = s.stats ?? [];
    const trend = (tr?: string) => (tr ? `<span class="trend ${tr}">${icon(tr === "up" ? "trend-up" : tr === "down" ? "trend-down" : "minus", ctx)}${tr === "up" ? "Up" : tr === "down" ? "Down" : "Flat"}</span>` : "");
    if (stats.length === 1) {
      const st = stats[0];
      return `<div class="frame"><div class="hero"><div><div class="v a"${countAttr(st.value)}>${esc(st.value)}</div></div><div>${eyebrow(s, 1)}<h2 class="a" style="--d:2">${rich(s.title ?? st.label)}</h2>${s.title ? `<div class="lb a" style="--d:3">${rich(st.label)}</div>` : ""}${lead(st.detail ?? s.body, 4)}${st.trend ? `<div class="a" style="--d:5;margin-top:28px">${trend(st.trend)}</div>` : ""}</div></div></div>`;
    }
    return `<div class="frame">${eyebrow(s)}<h2 class="a" style="--d:1">${rich(s.title)}</h2>${lead(s.body, 2)}
<div class="stats n${stats.length}" style="${grid(stats.length)}">${stats.map((st, i) => `<div class="stat a" style="--d:${i + 3};--sc:var(--c${(i % 6) + 1})"><div class="top">${st.icon ? icon(st.icon, ctx) : "<span></span>"}${trend(st.trend)}</div><div class="v"${countAttr(st.value)}>${esc(st.value)}</div><div class="lb">${rich(st.label)}</div>${st.detail ? `<div class="dt">${rich(st.detail)}</div>` : ""}</div>`).join("")}</div></div>`;
  },
  chart(s, ctx) {
    const c = s.chart;
    let chartHtml = "";
    if (c) {
      chartHtml = ctx.t.charts.engine === "chartjs"
        ? `<canvas data-chartjs="${esc(JSON.stringify(c))}"></canvas>`
        : s.variant === "wide" ? svgChart(c, ctx.t, 1560, c.series.length > 1 ? 400 : 450) : svgChart(c, ctx.t);
    }
    const notes = s.bullets?.length ? `<ul class="notes">${s.bullets.map((b, i) => `<li class="a" style="--d:${i + 3}"><span>${rich(b.text)}</span></li>`).join("")}</ul>` : "";
    return `<div class="frame"><div>${eyebrow(s)}<h2 class="a" style="--d:1">${rich(s.title)}</h2>${lead(s.body, 2)}${notes}</div><div class="card chart-card a" style="--d:2">${chartHtml}${c?.caption ? `<div class="cap">${esc(c.caption)}</div>` : ""}</div></div>`;
  },
  comparison(s, ctx) {
    const cmp = s.comparison ?? { left: { title: "Before", points: [] }, right: { title: "After", points: [] } };
    const side = (sd: typeof cmp.left, cls: string, ic: string, d: number) =>
      `<div class="card ${cls} a" style="--d:${d}"><h3>${esc(sd.title)}</h3><ul>${sd.points.map((p) => `<li>${icon(ic, ctx)}<span>${rich(p)}</span></li>`).join("")}</ul></div>`;
    const lt = cmp.left.tone ?? "negative", rt = cmp.right.tone ?? "positive";
    const toneCls = (x: string) => (x === "positive" ? "pos" : x === "negative" ? "neg" : "");
    const toneIc = (x: string) => (x === "positive" ? "check-circle" : x === "negative" ? "x-circle" : "circle");
    return `<div class="frame">${eyebrow(s)}<h2 class="a" style="--d:1">${rich(s.title)}</h2><div class="vs">${side(cmp.left, toneCls(lt), toneIc(lt), 2)}<div class="badge a" style="--d:3">VS</div>${side(cmp.right, toneCls(rt), toneIc(rt), 4)}</div>${cmp.verdict ? `<div class="verdict a" style="--d:5">${icon("arrow-right", ctx)}<span>${rich(cmp.verdict)}</span></div>` : ""}</div>`;
  },
  timeline(s, ctx) {
    const steps = s.bullets ?? [];
    return `<div class="frame"><div class="head">${eyebrow(s)}<h2 class="a" style="--d:1">${rich(s.title)}</h2></div><div class="tl" style="${grid(steps.length)}">${steps.map((b, i) => `<div class="step a" style="--d:${i + 2}"><div class="node">${b.icon ? icon(b.icon, ctx) : `<b>${i + 1}</b>`}</div><div class="lbl">${esc(b.label ?? `Step ${i + 1}`)}</div><div class="t">${rich(b.text)}</div>${b.detail ? `<div class="dt">${rich(b.detail)}</div>` : ""}</div>`).join("")}</div></div>`;
  },
  closing(s, ctx) {
    const cta = s.cta ? (() => {
      const url = safeUrl(s.cta.url);
      const inner = `${esc(s.cta.text)} ${icon("arrow-right", ctx)}`;
      return url ? `<a class="cta a" style="--d:3" href="${esc(url)}" target="_blank" rel="noopener">${inner}</a>` : `<span class="cta a" style="--d:3">${inner}</span>`;
    })() : "";
    return `<div class="glow" aria-hidden="true"></div><div class="frame">${eyebrow(s)}<h2 class="a" style="--d:1">${rich(s.title)}</h2>${lead(s.subtitle, 2)}${cta}</div>`;
  },
};
