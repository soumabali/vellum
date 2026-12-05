import type { Slide } from "../document";
import { BLOCK_SPECS, GRID_COLS, GRID_ROWS, gridMetrics, type Block, type LeafBlock } from "../freeform";
import { isDark, type DesignTokens } from "../tokens";
import { esc, rich, safeUrl } from "./util";
import { svgChart } from "./charts";
import { countAttr, icon, type SlideCtx } from "./layouts";
import { balanceBlocks } from "../compose";
import { INFOGRAPHIC_CSS, renderDiagram, renderMeter } from "./infographics";

type AnyBlock = Block | LeafBlock;
const GAP_PX = { none: 0, s: 12, m: 22, l: 36 } as const;
const PAD_PX = { none: 0, s: 20, m: 32, l: 48 } as const;
const GAP_EM = { none: 0, s: 0.35, m: 0.75, l: 1.25 } as const;

/** Organic closed blob from a seed (Catmull-Rom -> cubic Bezier), viewBox 0 0 200 200. */
function blobPath(seed: number): string {
  const n = 7, pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = 62 + 17 * Math.sin(a * 2 + seed * 1.7) + 11 * Math.cos(a * 3 + seed * 2.3);
    pts.push([100 + r * Math.cos(a), 100 + r * Math.sin(a)]);
  }
  const f = (v: number) => v.toFixed(1);
  let d = `M${f(pts[0][0])},${f(pts[0][1])}`;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
    d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)},${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)},${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])},${f(p2[1])}`;
  }
  return d + "Z";
}
const BLOBS: Record<string, string> = { blob: blobPath(1), blob2: blobPath(3.1), blob3: blobPath(5.4) };

const SHAPE_OPACITY: Record<string, number> = { glow: 0.55, dots: 0.45, grid: 0.3, stripes: 0.25, blob: 0.3, blob2: 0.3, blob3: 0.3, wave: 0.3, gradient: 0.85 };

function shapeHtml(b: AnyBlock, uid: string): string {
  const kind = b.shape ?? "blob";
  const op = b.opacity ?? SHAPE_OPACITY[kind] ?? 1;
  const st = `opacity:${op};${b.rotate ? `transform:rotate(${b.rotate}deg);` : ""}`;
  const grad = b.tone2 ? `<defs><linearGradient id="${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:var(--tc)"/><stop offset="1" style="stop-color:var(--tc2)"/></linearGradient></defs>` : "";
  const fill = b.tone2 ? `url(#${uid})` : "var(--tc)";
  const svg = (vb: string, body: string, par = "xMidYMid meet") => `<svg class="sh" viewBox="${vb}" preserveAspectRatio="${par}" style="${st}" aria-hidden="true">${grad}${body}</svg>`;
  switch (kind) {
    case "blob": case "blob2": case "blob3": return svg("0 0 200 200", `<path d="${BLOBS[kind]}" fill="${fill}"/>`);
    case "circle": return svg("0 0 100 100", `<circle cx="50" cy="50" r="50" fill="${fill}"/>`);
    case "ring": return svg("0 0 100 100", `<circle cx="50" cy="50" r="48" fill="none" stroke="${fill}" stroke-width="2.4"/>`);
    case "arc": return svg("0 0 200 100", `<path d="M0,100 A100,100 0 0 1 200,100 L160,100 A60,60 0 0 0 40,100 Z" fill="${fill}"/>`);
    case "wave": return svg("0 0 1200 240", `<path d="M0,120 C150,20 330,220 600,120 S1050,20 1200,120 L1200,240 L0,240 Z" fill="${fill}"/>`, "none");
    case "line": return svg("0 0 100 100", `<line x1="0" y1="100" x2="100" y2="0" stroke="${fill}" style="stroke-width:3px;vector-effect:non-scaling-stroke"/>`, "none");
    default: return `<div class="sh sh-${kind}" style="${st}" aria-hidden="true"></div>`;
  }
}

interface Dims { w: number; h: number }
interface Env { ctx: SlideCtx; t: DesignTokens; m: ReturnType<typeof gridMetrics>; uid: number; firstHeading: boolean; order: Map<AnyBlock, number> }

function trend(tr: string | undefined, ctx: SlideCtx) {
  return tr ? `<span class="trend ${tr}">${icon(tr === "up" ? "trend-up" : tr === "down" ? "trend-down" : "minus", ctx)}${tr === "up" ? "Up" : tr === "down" ? "Down" : "Flat"}</span>` : "";
}

/** Inner markup of a block (no wrapper). */
function inner(b: AnyBlock, env: Env, dims: Dims, inCard: boolean, tone: string): string {
  const { ctx, t } = env;
  const v = b.variant;
  switch (b.type) {
    case "heading": {
      const tag = env.firstHeading ? "h2" : "h3";
      env.firstHeading = false;
      return `<${tag} class="h">${rich(b.text)}</${tag}>`;
    }
    case "text": return `<p class="tx v-${v ?? "body"}">${rich(b.text)}</p>`;
    case "list": {
      const items = b.items ?? [];
      const variant = v ?? "bullets";
      const marker = (it: (typeof items)[number], i: number) =>
        variant === "numbered" ? `<span class="mk num">${String(i + 1).padStart(2, "0")}</span>`
        : variant === "check" ? `<span class="mk chk">${icon(it.icon ?? "check-circle", ctx)}</span>`
        : variant === "icons" ? `<span class="mk mchip">${icon(it.icon ?? "sparkle", ctx)}</span>`
        : variant === "plain" ? ""
        : `<span class="mk dot"></span>`;
      return `<ul class="ls v-${variant}" style="--lg:${GAP_EM[b.gap ?? "m"]}em">${items.map((it, i) => `<li class="a e-${enterOf(b, env, 0)}" style="--d:${(env.order.get(b) ?? 0) + (i + 1) * 0.6}">${marker(it, i)}<div class="lt"><div class="t">${rich(it.text)}</div>${it.detail ? `<div class="dt">${rich(it.detail)}</div>` : ""}</div></li>`).join("")}</ul>`;
    }
    case "stat":
      return `${b.icon || b.trend ? `<div class="top">${b.icon ? icon(b.icon, ctx) : "<span></span>"}${trend(b.trend, ctx)}</div>` : ""}<div class="v"${countAttr(b.value ?? "")}>${esc(b.value)}</div><div class="lb">${rich(b.label)}</div>${b.detail ? `<div class="dt">${rich(b.detail)}</div>` : ""}`;
    case "icon": return `<span class="ico v-${v ?? "plain"}">${icon(b.icon, ctx)}</span>`;
    case "image": {
      const url = safeUrl(b.asset);
      const ti = t.images;
      const ratio = inCard ? (b.ratio ?? "16:9") : "fill";
      const ar = ratio === "fill" ? "" : `aspect-ratio:${ratio.replace(":", "/")};`;
      const img = url
        ? `<img src="${esc(url)}" alt="${esc(b.alt ?? "")}" loading="lazy" style="object-fit:${b.fit ?? "cover"}">`
        : `<div class="ph">${icon("sparkle", ctx)}</div>`;
      return `<figure class="img v-${v ?? "rounded"} ov-${ti.overlay}${ti.grayscale ? " gray" : ""}${ratio === "fill" ? " fill" : ""}" style="${ar}">${img}</figure>`;
    }
    case "chart": {
      const c = b.chart;
      if (!c) return "";
      const chartHtml = t.charts.engine === "chartjs"
        ? `<canvas data-chartjs="${esc(JSON.stringify(c))}"></canvas>`
        : svgChart(c, t, Math.max(360, Math.round(dims.w)), Math.max(220, Math.round(dims.h - (c.series.length > 1 ? 56 : 0) - (c.caption ? 40 : 0))));
      return `<div class="cbox">${chartHtml}</div>${c.caption ? `<div class="cap">${esc(c.caption)}</div>` : ""}`;
    }
    case "quote":
      return `<div class="qm" aria-hidden="true">&ldquo;</div><blockquote>${rich(b.text)}</blockquote>${b.author ? `<div class="who"><b>${esc(b.author)}</b>${b.role ? `<span>${esc(b.role)}</span>` : ""}</div>` : ""}`;
    case "badge": return `<span class="bd v-${v ?? "soft"}">${b.icon ? icon(b.icon, ctx) : ""}${esc(b.text)}</span>`;
    case "button": {
      const url = safeUrl(b.url);
      const body = `${esc(b.text)}${icon("arrow-right", ctx)}`;
      return url && /^https?:/.test(url) ? `<a class="btn v-${v ?? "solid"}" href="${esc(url)}" target="_blank" rel="noopener">${body}</a>` : `<span class="btn v-${v ?? "solid"}">${body}</span>`;
    }
    case "divider": return `<div class="dv v-${v ?? "line"} dir-${b.direction ?? "row"}"></div>`;
    case "spacer": return `<div class="sp"></div>`;
    case "shape": return shapeHtml(b, `fs${ctx.index}-${env.uid++}`);
    case "meter": return renderMeter(b, dims, t, ctx);
    case "diagram": return renderDiagram(b, dims, t, ctx);
    case "steps": {
      const items = b.items ?? [];
      const dir = b.direction ?? "row";
      return `<div class="sts dir-${dir}" style="--n:${items.length};--sg:${GAP_EM[b.gap ?? "m"] * 1.4}em">${items.map((it, i) => `<div class="si a e-${enterOf(b, env, 0)}" style="--d:${(env.order.get(b) ?? 0) + (i + 1) * 0.7}"><div class="nd">${it.icon ? icon(it.icon, ctx) : `<b>${i + 1}</b>`}</div><div class="sx">${it.label ? `<div class="lbl">${esc(it.label)}</div>` : ""}<div class="t">${rich(it.text)}</div>${it.detail ? `<div class="dt">${rich(it.detail)}</div>` : ""}</div></div>`).join("")}</div>`;
    }
    case "card": {
      const kids = ((b as Block).blocks ?? []);
      const pad = PAD_PX[b.pad ?? "m"], gap = GAP_PX[b.gap ?? "m"];
      const dir = b.direction ?? "column";
      const iw = dims.w - 2 * pad, ih = dims.h - 2 * pad;
      const kd = (c: LeafBlock): Dims => ({ w: dir === "row" ? iw / Math.max(1, kids.length) : iw, h: c.type === "chart" ? ih * (kids.length > 1 ? 0.62 : 1) : ih });
      void tone;
      return kids.map((c) => wrap(c, env, kd(c), true)).join("");
    }
  }
}

function enterOf(b: AnyBlock, env: Env, _d: number) {
  const e = b.enter ?? "auto";
  return e === "auto" ? (b.type === "shape" ? "fade" : env.ctx.enter) : e;
}

const TEXTY = new Set(["heading", "text", "list", "quote", "stat", "icon", "badge", "button", "steps", "meter", "diagram"]);
const DEFAULT_TONE: Record<string, string> = { meter: "accent", diagram: "accent", stat: "accent", icon: "accent", badge: "accent", button: "accent", shape: "accent" };

function wrap(b: AnyBlock, env: Env, dims: Dims, inCard = false): string {
  const type = b.type;
  const variant = b.variant;
  let tone = b.tone ?? DEFAULT_TONE[type] ?? "default";
  if (type === "text" && !b.tone) tone = variant === "lead" || variant === "caption" || variant === "eyebrow" ? "muted" : variant === "label" ? "accent" : "default";
  if (type === "card" && !b.tone) tone = "default";
  const cls = ["fb", `fb-${type}`, `t-${tone}`];
  if (b.tone2) cls.push(`u-${b.tone2}`);
  if (type === "card") {
    const v = variant ?? "outline";
    const ink = tone !== "default" && tone !== "soft" && tone !== "surface";
    cls.push(`cv-${v}`, tone === "default" ? "dn" : v === "outline" ? "to" : v === "glass" ? "tg" : ink ? "tf" : "ts", `dir-${b.direction ?? "column"}`);
  }
  if (b.align) cls.push(`al-${b.align}`);
  if (b.valign) cls.push(`va-${b.valign}`);
  else if (type === "card") cls.push("va-center");
  else if (type === "badge" || (type === "text" && variant === "eyebrow")) cls.push("va-end");
  if (b.grow) cls.push("grow");
  if (TEXTY.has(type) || type === "image") cls.push(`sz-${b.size ?? BLOCK_SPECS[type].defaultSize ?? "m"}`);
  else if (type === "spacer") cls.push(`sz-${b.size ?? "m"}`);
  const enter = enterOf(b, env, 0);
  const own = type !== "list" && type !== "steps" && enter !== "none";
  if (own) cls.push("a", `e-${enter}`);
  const styles: string[] = [];
  if (own) styles.push(`--d:${Math.min(14, env.order.get(b) ?? 0)}`);
  if (type === "card") styles.push(`--pad:${PAD_PX[b.pad ?? "m"]}px`, `--cg:${GAP_PX[b.gap ?? "m"]}px`);
  if (!inCard) {
    const { col = 1, row = 1, w = 1, h = 1 } = b as { col?: number; row?: number; w?: number; h?: number };
    styles.push(`grid-column:${col}/span ${w}`, `grid-row:${row}/span ${h}`);
    if (b.layer === "front") cls.push("zf"); else if (b.layer === "back" || (type === "shape" && !b.layer)) cls.push("zb");
    if (b.bleed) {
      if (col === 1) styles.push("margin-left:calc(var(--m) * -1)");
      if (col + w - 1 === GRID_COLS) styles.push("margin-right:calc(var(--m) * -1)");
      if (row === 1) styles.push("margin-top:calc(var(--m) * -1)");
      if (row + h - 1 === GRID_ROWS) styles.push("margin-bottom:calc(var(--m) * -1)");
    }
  }
  return `<div class="${cls.join(" ")}"${styles.length ? ` style="${styles.join(";")}"` : ""}>${inner(b, env, dims, inCard, tone)}</div>`;
}

export function renderFreeform(s: Slide, ctx: SlideCtx): string {
  // stored slides are rebalanced at render time too, so older decks benefit without a re-run
  const blocks = s.arrange ? (s.blocks ?? []) : balanceBlocks(s.blocks ?? []);
  const m = gridMetrics(ctx.t, s.density);
  // stagger in reading order (row, then column); shapes arrive first
  const sorted = blocks.map((b, i) => ({ b, i })).sort((a, c) => (a.b.row ?? 1) - (c.b.row ?? 1) || (a.b.col ?? 1) - (c.b.col ?? 1) || a.i - c.i);
  const order = new Map<AnyBlock, number>();
  let n = 0;
  for (const { b } of sorted) {
    if (b.order !== undefined) order.set(b, b.order);
    else order.set(b, b.type === "shape" ? 0 : ++n);
    if (b.type === "card") for (const c of (b as Block).blocks ?? []) order.set(c, (order.get(b) ?? 0) + 1 + (((b as Block).blocks ?? []).indexOf(c)) * 0.5);
  }
  const env: Env = { ctx, t: ctx.t, m, uid: 0, firstHeading: true, order };
  const html = blocks.map((b) => {
    const w = b.w ?? 1, h = b.h ?? 1;
    return wrap(b, env, { w: w * m.colW + (w - 1) * m.gap, h: h * m.rowH + (h - 1) * m.gap });
  }).join("");
  return `<div class="ff" style="--ffg:${m.gap}px">${html}</div>`;
}

/** Contrast ink for a chart colour used as a card fill. */
export function toneVars(t: DesignTokens): string {
  const ink = (hex: string) => (isDark(hex) ? "#ffffff" : "#101114");
  return [0, 1, 2, 3, 4, 5].map((i) => `.t-c${i + 1}{--fg:var(--c${i + 1});--tc:var(--c${i + 1});--ti:${ink(t.colors.chart[i % t.colors.chart.length])}}.u-c${i + 1}{--tc2:var(--c${i + 1})}`).join("");
}

export function freeformCss(t: DesignTokens): string {
  return freeformBase(t) + INFOGRAPHIC_CSS;
}
function freeformBase(t: DesignTokens): string {
  return `
/* freeform: 12x8 grid canvas */
.ff{position:absolute;inset:var(--m);display:grid;grid-template-columns:repeat(${GRID_COLS},minmax(0,1fr));grid-template-rows:repeat(${GRID_ROWS},minmax(0,1fr));gap:var(--ffg)}
.fb{min-width:0;min-height:0;display:flex;flex-direction:column;justify-content:flex-start;position:relative;z-index:2;color:var(--fg)}
.fb.zb{z-index:1}.fb.zf{z-index:4}
.fb.va-center{justify-content:center}.fb.va-end{justify-content:flex-end}
.fb.al-center{align-items:center;text-align:center}.fb.al-end{align-items:flex-end;text-align:right}
.fb.grow{flex:1 1 0}
.t-default{--fg:var(--text);--tc:var(--text);--ti:var(--bg-solid)}
.t-muted{--fg:var(--muted);--tc:var(--muted);--ti:var(--bg-solid)}
.t-accent{--fg:var(--accent);--tc:var(--accent);--ti:var(--accent-ink)}
.t-inverse{--fg:var(--bg-solid);--tc:var(--text);--ti:var(--bg-solid)}
.t-surface{--fg:var(--text);--tc:var(--surface);--ti:var(--text)}
.t-soft{--fg:var(--accent);--tc:var(--soft);--ti:var(--text)}
.u-default{--tc2:var(--text)}.u-muted{--tc2:var(--muted)}.u-accent{--tc2:var(--accent)}.u-inverse{--tc2:var(--text)}.u-surface{--tc2:var(--surface)}.u-soft{--tc2:var(--soft)}
${toneVars(t)}
.bg-accent .t-accent{--fg:var(--accent-ink);--tc:var(--accent-ink);--ti:var(--accent)}
.bg-accent .u-accent{--tc2:var(--accent-ink)}
/* type sizes: the token type scale */
.sz-xs{font-size:var(--fs-xs)}.sz-s{font-size:var(--fs-s)}.sz-m{font-size:var(--fs-b)}.sz-l{font-size:var(--fs-l)}.sz-xl{font-size:var(--fs-h3)}.sz-2xl{font-size:var(--fs-h2)}.sz-3xl{font-size:var(--fs-h1)}.sz-4xl{font-size:var(--fs-d)}.sz-mega{font-size:var(--fs-mega)}
.fb .h{font-size:1em;line-height:1.04;color:var(--fg)}
.fb-heading.sz-4xl .h,.fb-heading.sz-mega .h{line-height:.95;letter-spacing:-.035em}
.fb-heading{max-width:100%}
.fb .tx{font-size:1em;max-width:62ch}
.fb .tx.v-lead{font-size:1.18em;line-height:1.38}
.fb .tx.v-caption{font-size:.8em;line-height:1.4}
.fb .tx.v-eyebrow{font-size:.7em;font-weight:600;letter-spacing:.16em;text-transform:uppercase;display:inline-flex;align-items:center;gap:.9em}
.fb .tx.v-eyebrow::before{content:"";flex:none;width:.9em;height:.9em;border-radius:50%;background:var(--hl,var(--accent));box-shadow:0 0 0 .4em var(--soft)}
.fb .tx.v-label{font-size:.7em;font-weight:700;letter-spacing:.14em;text-transform:uppercase}
.fb-text.al-center .tx{margin-inline:auto}
/* list */
.ls{list-style:none;display:flex;flex-direction:column;gap:var(--lg);width:100%}
.ls li{display:flex;gap:.75em;align-items:flex-start;line-height:1.3}
.ls .t{font-weight:600;color:var(--text)}
.ls .dt{font-size:.8em;color:var(--muted);margin-top:.25em;line-height:1.4}
.fb-list .ls .t{color:var(--fg)}
.ls .mk{flex:none}
.ls .mk.dot{width:.4em;height:.4em;border-radius:50%;background:var(--accent);margin-top:.5em;margin-right:.15em}
.ls .mk.num{font-family:var(--font-h);color:var(--accent);min-width:1.9em;font-variant-numeric:tabular-nums}
.ls .mk.chk .ic{color:var(--accent);font-size:1.25em;margin-top:-.05em}
.ls .mk.mchip{width:1.9em;height:1.9em;display:grid;place-items:center;border-radius:calc(var(--r) * .7 + 2px);background:var(--soft);color:var(--accent);font-size:1em}
.ls .mk.mchip .ic{font-size:1.1em}
.ls.v-plain li{padding:calc(var(--lg) * .8) 0;border-top:1px solid var(--line)}
.ls.v-plain li:last-child{border-bottom:1px solid var(--line)}
.ls.v-plain{gap:0}
/* stat */
.fb-stat{line-height:1}
.fb-stat .v{font-family:var(--font-h);font-weight:var(--wh);font-size:1em;line-height:.92;letter-spacing:-.035em;color:var(--fg);font-variant-numeric:tabular-nums;white-space:nowrap}
.fb-stat .lb{margin-top:.28em;font-size:var(--fs-b);font-weight:600;line-height:1.25;color:var(--text)}
.fb-stat .dt{margin-top:.5em;font-size:var(--fs-s);color:var(--muted);line-height:1.4}
.fb-stat .top{display:flex;gap:16px;align-items:center;margin-bottom:.4em;font-size:var(--fs-l);color:var(--muted)}
.fb-stat .trend{font-size:var(--fs-xs)}
.fb-stat.tn .lb,.tn .fb-stat .lb{color:inherit}
/* icon */
.fb-icon .ico{display:inline-grid;place-items:center;color:var(--fg);font-size:1em;line-height:1}
.fb-icon .ico.v-chip,.fb-icon .ico.v-circle{width:1.9em;height:1.9em;background:var(--soft)}
.fb-icon .ico.v-chip{border-radius:calc(var(--r) * .9 + 4px)}.fb-icon .ico.v-circle{border-radius:50%}
.fb-icon .ico.v-chip .ic,.fb-icon .ico.v-circle .ic{font-size:.66em}

/* image */
.fb-image .img{flex:1;min-height:0;position:relative;overflow:hidden;background:var(--surface);border-radius:var(--ir);width:100%}
.fb-image .img img{display:block;width:100%;height:100%;object-fit:cover}
.fb-image .img.v-square{border-radius:0}.fb-image .img.v-arch{border-radius:999px 999px var(--ir) var(--ir)}
.fb-image .img.v-circle{border-radius:50%;aspect-ratio:1/1;flex:none;width:auto;height:100%;max-width:100%;align-self:center}
.fb-image .img.gray img{filter:grayscale(1) contrast(1.05)}
.fb-image .img.ov-gradient::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,transparent 50%,color-mix(in srgb,var(--bg-solid) 70%,transparent))}
.fb-image .img.ov-tint::after{content:"";position:absolute;inset:0;background:var(--accent);mix-blend-mode:multiply;opacity:.3}
.fb-image .img .ph{position:absolute;inset:0;display:grid;place-items:center;font-size:120px;color:var(--accent);background:radial-gradient(circle at 30% 20%,color-mix(in srgb,var(--accent) 30%,transparent),transparent 60%),var(--surface)}
.card-img .img{flex:none}
.fb-card .fb-image .img:not(.fill){flex:none}
.fb-card .fb-image .img.fill{flex:1}
/* chart */
.fb-chart .cbox{flex:1;min-height:0;position:relative}
.fb-chart .cbox canvas{position:absolute;inset:0;width:100% !important;height:100% !important}
.fb-chart .chart{width:100%;height:auto}
.fb-chart .cap{margin-top:12px;font-size:var(--fs-xs);color:var(--muted)}
.fb-chart .donut-wrap{gap:36px}.fb-chart .donut-legend{min-width:0}
/* quote */
.fb-quote .qm{font-family:var(--font-h);font-size:3em;line-height:.6;color:var(--accent);height:.5em;margin-bottom:.15em;opacity:.95}
.fb-quote blockquote{font-family:var(--font-h);font-weight:var(--wh);font-size:1em;line-height:1.16;letter-spacing:var(--track);text-wrap:balance;color:var(--fg)}
.fb-quote .who{margin-top:.8em;font-size:var(--fs-s);font-family:var(--font-b);display:flex;gap:.9em;align-items:center;color:var(--text);flex-wrap:wrap}
.fb-quote .who::before{content:"";width:2.2em;height:3px;background:var(--accent)}
.fb-quote .who span{color:var(--muted)}
.fb-quote.al-center .who{justify-content:center}.fb-quote.al-center .who::before{display:none}
/* badge, button */
.bd{display:inline-flex;align-items:center;gap:.5em;font-size:1em;font-weight:600;letter-spacing:.04em;padding:.42em 1em;border-radius:999px;white-space:nowrap}
.bd .ic{font-size:1.15em}
.bd.v-soft{background:color-mix(in srgb,var(--tc) 16%,transparent);color:var(--fg)}
.bd.v-solid{background:var(--tc);color:var(--ti)}
.bd.v-outline{border:1.5px solid var(--tc);color:var(--fg)}
.fb-badge,.fb-button,.fb-icon{align-items:flex-start}
.fb-badge.al-center,.fb-button.al-center,.fb-icon.al-center{align-items:center}.fb-badge.al-end,.fb-button.al-end,.fb-icon.al-end{align-items:flex-end}
.btn{display:inline-flex;align-items:center;gap:.6em;font-size:1em;font-weight:700;padding:.7em 1.4em;border-radius:999px;text-decoration:none;white-space:nowrap}
.btn.v-solid{background:var(--tc);color:var(--ti)}
.btn.v-outline{border:2px solid var(--tc);color:var(--fg)}
/* divider, spacer */
.fb-divider{justify-content:center}.fb-card.dir-row>.fb-divider{align-self:stretch}
.dv{flex:none;border:0;color:var(--text)}
.dv.dir-row{width:100%;height:0;border-top:2px solid var(--line)}
.dv.dir-column{flex:1;min-height:1em;width:0;border-left:2px solid var(--line);align-self:center}
.dv.v-dashed.dir-row{border-top:2px dashed var(--line)}.dv.v-dashed.dir-column{border-left:2px dashed var(--line)}
.dv.v-accent.dir-row{border-top:4px solid var(--accent);border-radius:4px}.dv.v-accent.dir-column{border-left:4px solid var(--accent)}
.dv.v-thick.dir-row{border-top:8px solid var(--text);border-radius:4px;width:30%}.dv.v-thick.dir-column{border-left:8px solid var(--text)}
.sp{height:1em}.fb-spacer.grow .sp{height:auto}
/* shapes */
.fb-shape{display:block;pointer-events:none}
.fb-shape .sh{width:100%;height:100%;display:block}
.fb-shape svg.sh{overflow:visible}
.sh-square{background:var(--tc);border-radius:var(--r)}
.sh-pill{background:var(--tc);border-radius:999px}
.sh-glow{background:radial-gradient(circle,color-mix(in srgb,var(--tc) 85%,transparent),transparent 68%)}
.sh-gradient{background:linear-gradient(135deg,var(--tc),var(--tc2,transparent));border-radius:var(--r)}
.sh-dots{background:radial-gradient(var(--tc) 2.6px,transparent 3.2px) 0 0/38px 38px}
.sh-grid{background:linear-gradient(var(--tc) 1.5px,transparent 1.5px) 0 0/72px 72px,linear-gradient(90deg,var(--tc) 1.5px,transparent 1.5px) 0 0/72px 72px}
.sh-stripes{background:repeating-linear-gradient(135deg,var(--tc) 0 3px,transparent 3px 24px)}
/* steps */
.sts{position:relative;display:grid;gap:var(--sg);width:100%}
.sts.dir-row{grid-template-columns:repeat(var(--n),minmax(0,1fr))}
.sts .si{position:relative;display:flex;gap:.8em}
.sts .nd{flex:none;width:2.3em;height:2.3em;border-radius:50%;display:grid;place-items:center;background:var(--bg-solid);border:2.5px solid var(--accent);color:var(--accent);font-family:var(--font-h);font-weight:var(--wh);font-size:1em;position:relative;z-index:1}
.sts .nd .ic{font-size:1.1em}
.sts .lbl{font-size:.62em;letter-spacing:.14em;text-transform:uppercase;color:var(--accent);font-weight:700;margin-bottom:.3em}
.sts .t{font-family:var(--font-h);font-weight:var(--wh);line-height:1.15;color:var(--text);letter-spacing:var(--track)}
.sts .dt{font-size:.8em;color:var(--muted);margin-top:.35em;line-height:1.4}
.sts.dir-row .si{flex-direction:column;gap:.9em}
.sts.dir-row::before{content:"";position:absolute;left:1.15em;right:1.15em;top:1.15em;height:3px;background:linear-gradient(90deg,var(--accent),var(--c2));opacity:.7}
.sts.dir-column .si:not(:last-child)::after{content:"";position:absolute;left:calc(1.15em - 1.5px);top:2.4em;bottom:calc(var(--sg) * -1 - .1em);width:3px;background:var(--line)}
/* card */
.fb-card{align-items:stretch;display:flex;flex-direction:column;padding:var(--pad);gap:var(--cg);border-radius:var(--r);overflow:hidden;color:var(--text)}
.fb-card.dir-row{flex-direction:row;align-items:center}
.fb-card.dir-row.va-start{align-items:flex-start}.fb-card.dir-row.va-end{align-items:flex-end}
.fb-card.dir-row>.fb{flex:1 1 0}
.fb-card.dir-row>.fb-icon,.fb-card.dir-row>.fb-badge,.fb-card.dir-row>.fb-button,.fb-card.dir-row>.fb-spacer,.fb-card.dir-row>.fb-divider{flex:none}
.fb-card .fb{z-index:auto}
.fb-card.al-center>.fb{align-items:center;text-align:center}
.fb-card.al-end>.fb{align-items:flex-end;text-align:right}
.fb-card>.fb-stat,.fb-card>.fb-heading,.fb-card>.fb-text,.fb-card>.fb-list,.fb-card>.fb-quote,.fb-card>.fb-steps{flex:none}
.fb-card>.grow{flex:1 1 0}
.fb-card>.fb-chart{flex:1 1 0}
.fb-card.va-center{justify-content:center}.fb-card.va-end{justify-content:flex-end}
.fb-card.dir-row.va-center{align-items:center}
.fb-card.dn.cv-outline{background:var(--card);border:1px solid var(--line)}
.fb-card.dn.cv-solid{background:var(--surface);border:1px solid transparent}
.fb-card.dn.cv-glass{background:color-mix(in srgb,var(--text) 6%,transparent);border:1px solid color-mix(in srgb,var(--text) 14%,transparent);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px)}
.fb-card.dn.cv-flat{background:color-mix(in srgb,var(--text) 5%,transparent);border:0}
.fb-card.to{background:transparent;border:2px solid var(--tc)}
.fb-card.tg{background:color-mix(in srgb,var(--tc) 22%,transparent);border:1px solid color-mix(in srgb,var(--tc) 40%,transparent);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px)}
.fb-card.ts{background:var(--tc);border:1px solid var(--line)}
.fb-card.tf{--ci:var(--ti);--cf:var(--tc);background:var(--tc);color:var(--ci);border:1px solid transparent}
.fb-card.tf>.fb{--text:var(--ci);--muted:color-mix(in srgb,var(--ci) 72%,transparent);--line:color-mix(in srgb,var(--ci) 24%,transparent);--soft:color-mix(in srgb,var(--ci) 14%,transparent);--hl:var(--ci);--accent:var(--ci);--bg-solid:var(--cf)}
.fb-card.tf.t-inverse>.fb{--accent:var(--k-accent);--hl:var(--k-accent)}
`;
}
