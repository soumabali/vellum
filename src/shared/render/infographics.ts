import { fsPx, type Block, type LeafBlock } from "../freeform";
import type { DesignTokens } from "../tokens";
import { esc, rich } from "./util";
import { icon, type SlideCtx } from "./layouts";

/**
 * Infographic blocks (meter, diagram): pure SVG + HTML, themed from tokens, no JS.
 * Text sizes are chosen from the block's pixel box so labels never overflow.
 */
type AnyBlock = Block | LeafBlock;
interface Dims { w: number; h: number }
type Item = NonNullable<AnyBlock["items"]>[number];

const n1 = (n: number) => Math.round(n * 10) / 10;
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));
const ACC = "var(--tc,var(--accent))";

/** Largest font (px) at which `text` fits `w` x `h`, between min and max. */
function fitPx(text: string, w: number, h: number, max: number, min = 14, cw = 0.52, lh = 1.25): number {
  const len = Math.max(1, text.length);
  for (let px = max; px > min; px -= 1) {
    const lines = Math.ceil((len * px * cw) / Math.max(1, w));
    if (lines * px * lh <= h) return px;
  }
  return min;
}

/** Largest font (px) at which every item (title 1.12em + detail .8em, optional chip/tag rows) fits a w x h node. */
function fitNode(items: Item[], w: number, h: number, max: number, min = 13, extraEm = 0): number {
  const lines = (len: number, size: number, tw: number) => Math.max(1, Math.ceil((len * size * 0.5) / Math.max(20, tw)));
  const word = items.reduce((m, it) => Math.max(m, ...it.text.split(/\s+/).map((x) => x.length), 1), 1);
  for (let px = max; px > min; px -= 0.5) {
    const tw = w - 2 * px;
    if (word * px * 1.12 * 0.56 > tw) continue; // the longest word must fit on one line
    let worst = 0;
    for (const it of items) {
      const tt = lines(it.text.length, px * 1.12, tw) * px * 1.12 * 1.12;
      const dd = it.detail ? lines(it.detail.length, px * 0.8, tw) * px * 0.8 * 1.38 + px * 0.35 : 0;
      worst = Math.max(worst, tt + dd);
    }
    if (worst + px * (1.8 + 0.7 + extraEm) <= h) return px;
  }
  return min;
}

/** "72%" -> 0.72 ; "7/10" -> 0.7 (+ parts) ; "72" -> 0.72. */
export function parseMeter(value: string | undefined): { ratio: number; a: number; b: number; frac: boolean } {
  const v = String(value ?? "");
  const f = v.match(/(\d+(?:[.,]\d+)?)\s*(?:\/|of|dari)\s*(\d+)/i);
  if (f) { const a = Number(f[1].replace(",", ".")), b = Math.max(1, Number(f[2])); return { ratio: clamp(a / b, 0, 1), a, b, frac: true }; }
  const m = v.match(/(\d+(?:[.,]\d+)?)/);
  const n = m ? Number(m[1].replace(",", ".")) : 0;
  return { ratio: clamp(n / 100, 0, 1), a: n, b: 100, frac: false };
}

function ring(b: AnyBlock, d: Dims, t: DesignTokens): string {
  const { ratio } = parseMeter(b.value);
  const base = fsPx(t, (b.size ?? "3xl") as never);
  const size = Math.min(d.w, d.h - (b.label ? base * 0.9 : 0));
  const r = 84, c = 2 * Math.PI * r;
  return `<div class="mt-ring" style="--sz:${n1(size)}px"><svg viewBox="0 0 200 200" aria-hidden="true"><circle cx="100" cy="100" r="${r}" fill="none" stroke="var(--line)" stroke-width="16"/><circle cx="100" cy="100" r="${r}" fill="none" stroke="${ACC}" stroke-width="16" stroke-linecap="round" stroke-dasharray="${n1(c * ratio)} ${n1(c)}" transform="rotate(-90 100 100)"/></svg><div class="num" style="font-size:${n1(size * 0.27)}px">${esc(b.value)}</div></div>${b.label ? `<div class="lbl" style="font-size:${n1(Math.min(fsPx(t, "m"), size * 0.12 + 8))}px">${rich(b.label)}</div>` : ""}${b.detail ? `<div class="dtl">${rich(b.detail)}</div>` : ""}`;
}

function gauge(b: AnyBlock, d: Dims, t: DesignTokens): string {
  const { ratio } = parseMeter(b.value);
  const base = fsPx(t, (b.size ?? "3xl") as never);
  const w = Math.min(d.w, (d.h - (b.label ? base * 0.8 : 0)) * 1.75);
  const a = Math.PI * (1 - ratio); // needle angle
  const nx = 100 + 80 * Math.cos(a), ny = 100 - 80 * Math.sin(a);
  return `<div class="mt-gauge" style="width:${n1(w)}px"><svg viewBox="0 0 200 118" aria-hidden="true"><path d="M20,100 A80,80 0 0 1 180,100" fill="none" stroke="var(--line)" stroke-width="16" stroke-linecap="round"/><path d="M20,100 A80,80 0 0 1 180,100" fill="none" stroke="${ACC}" stroke-width="16" stroke-linecap="round" pathLength="100" stroke-dasharray="${n1(ratio * 100)} 100"/><circle cx="${n1(nx)}" cy="${n1(ny)}" r="11" fill="var(--bg-solid)" stroke="${ACC}" stroke-width="5"/></svg><div class="num" style="font-size:${n1(w * 0.2)}px">${esc(b.value)}</div></div>${b.label ? `<div class="lbl" style="font-size:${n1(Math.min(fsPx(t, "m"), w * 0.07 + 8))}px">${rich(b.label)}</div>` : ""}${b.detail ? `<div class="dtl">${rich(b.detail)}</div>` : ""}`;
}

function bar(b: AnyBlock, d: Dims, t: DesignTokens): string {
  const { ratio } = parseMeter(b.value);
  const px = Math.min(fsPx(t, "l"), Math.max(16, d.h * 0.2));
  return `<div class="mt-bar" style="font-size:${n1(px)}px"><div class="hd"><span>${rich(b.label ?? "")}</span><b>${esc(b.value)}</b></div><div class="trk"><i style="width:${n1(ratio * 100)}%"></i></div>${b.detail ? `<div class="dtl">${rich(b.detail)}</div>` : ""}</div>`;
}

function bars(b: AnyBlock, d: Dims, t: DesignTokens): string {
  const items = b.items ?? [];
  const nums = items.map((it) => parseMeter(it.detail ?? it.label).a);
  const pct = items.some((it) => /%/.test(it.detail ?? it.label ?? ""));
  const max = pct ? 100 : Math.max(1, ...nums);
  const px = Math.min(fsPx(t, "l"), Math.max(15, (d.h / items.length) * 0.34));
  return `<div class="mt-bars" style="font-size:${n1(px)}px">${items.map((it, i) => `<div class="row"><span class="nm">${rich(it.text)}</span><div class="trk"><i style="width:${n1(clamp((nums[i] / max) * 100, 2, 100))}%;${i === 0 ? "" : `opacity:${n1(Math.max(0.45, 1 - i * 0.14))}`}"></i></div><b>${esc(it.detail ?? it.label ?? "")}</b></div>`).join("")}</div>`;
}

function pictogram(b: AnyBlock, d: Dims, t: DesignTokens, ctx: SlideCtx): string {
  const { a, b: total0, frac, ratio } = parseMeter(b.value);
  const total = frac ? clamp(total0, 1, 24) : 10;
  const on = frac ? clamp(Math.round(a), 0, total) : Math.round(ratio * 10);
  const head = fsPx(t, (b.size ?? "2xl") as never);
  const avail = { w: d.w, h: d.h - head * 1.3 - (b.label ? head * 0.5 : 0) };
  let cols = 1, best = 0;
  for (let c = 1; c <= total; c++) { const rows = Math.ceil(total / c); const cell = Math.min(avail.w / c, avail.h / rows); if (cell > best) { best = cell; cols = c; } }
  const cell = clamp(best, 24, 160);
  const ic = b.icon ?? "user";
  const cells = Array.from({ length: total }, (_, i) => `<span class="${i < on ? "on" : ""}" style="width:${n1(cell)}px;height:${n1(cell)}px">${icon(ic, ctx)}</span>`).join("");
  return `<div class="mt-picto"><div class="num" style="font-size:${n1(head)}px">${esc(b.value)}</div><div class="gridp" style="grid-template-columns:repeat(${cols},auto);font-size:${n1(cell * 0.72)}px">${cells}</div></div>${b.label ? `<div class="lbl" style="font-size:${n1(fsPx(t, "m"))}px">${rich(b.label)}</div>` : ""}`;
}

export function renderMeter(b: AnyBlock, d: Dims, t: DesignTokens, ctx: SlideCtx): string {
  switch (b.variant ?? "ring") {
    case "gauge": return gauge(b, d, t);
    case "bar": return bar(b, d, t);
    case "bars": return bars(b, d, t);
    case "pictogram": return pictogram(b, d, t, ctx);
    default: return ring(b, d, t);
  }
}

// --------------------------------------------------------------------------------------------- diagrams
const chipHtml = (it: Item, i: number, ctx: SlideCtx) => `<span class="gchip">${it.icon ? icon(it.icon, ctx) : `<b>${esc(it.label ?? String(i + 1))}</b>`}</span>`;
const arrowSvg = (dir: "right" | "down") => `<svg class="arw" viewBox="0 0 48 48" aria-hidden="true"><path d="${dir === "right" ? "M6 24h32M28 12l12 12-12 12" : "M24 6v32M12 28l12 12 12-12"}" fill="none" stroke="${ACC}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const longest = (items: Item[]) => items.reduce((m, it) => Math.max(m, it.text.length, (it.detail ?? "").length * 0.8), 1);

function flow(b: AnyBlock, d: Dims, t: DesignTokens, ctx: SlideCtx): string {
  const items = b.items ?? [];
  const col = (b.direction ?? "row") === "column";
  const n = items.length;
  const slotW = col ? d.w : (d.w - (n - 1) * 56) / n;
  const slotH = col ? (d.h - (n - 1) * 44) / n : d.h;
  const px = col ? fitNode(items, slotW - 4.2 * 20, slotH, fsPx(t, "2xl"), 14, -0.4) : fitNode(items, slotW, slotH, fsPx(t, "xl"), 14, 2.4);
  return `<div class="dg-flow ${col ? "col" : ""}" style="font-size:${n1(px)}px">${items.map((it, i) => `${i ? arrowSvg(col ? "down" : "right") : ""}<div class="nd${i === n - 1 && n > 1 ? " last" : ""}">${chipHtml(it, i, ctx)}<div class="tx"><div class="tt">${rich(it.text)}</div>${it.detail ? `<div class="dd">${rich(it.detail)}</div>` : ""}</div></div>`).join("")}</div>`;
}

function beforeAfter(b: AnyBlock, d: Dims, t: DesignTokens): string {
  const items = (b.items ?? []).slice(0, 3);
  const n = items.length;
  const px = fitNode(items, (d.w - (n - 1) * 90) / n, d.h, fsPx(t, "3xl"), 15, 2.2);
  const lab = (i: number, it: Item) => it.label ?? (n === 2 ? (i === 0 ? "Before" : "After") : String(i + 1));
  return `<div class="dg-ba" style="font-size:${n1(px)}px">${items.map((it, i) => `${i ? arrowSvg("right") : ""}<div class="pn ${i === n - 1 ? "to" : "from"}"><span class="tag">${esc(lab(i, it))}</span><div class="tt">${rich(it.text)}</div>${it.detail ? `<div class="dd">${rich(it.detail)}</div>` : ""}</div>`).join("")}</div>`;
}

const mixAcc = (p: number) => `color-mix(in srgb,var(--accent) ${Math.round(p)}%,var(--bg-solid))`;

function funnel(b: AnyBlock, d: Dims, t: DesignTokens): string {
  const items = b.items ?? [];
  const n = items.length;
  const lh = (d.h - (n - 1) * 8) / n;
  const px = fitPx("x".repeat(Math.round(longest(items))), d.w * 0.42, lh * 0.8, fsPx(t, "l"), 14);
  return `<div class="dg-funnel" style="font-size:${n1(px)}px">${items.map((it, i) => {
    const w = 100 - (i * 62) / Math.max(1, n);
    const dark = i < n / 2;
    return `<div class="ly" style="width:${n1(w)}%;height:${n1(lh)}px;background:${mixAcc(100 - (i * 55) / Math.max(1, n - 1 || 1))};color:${dark ? "var(--accent-ink)" : "var(--text)"}">${it.label ? `<b>${esc(it.label)}</b>` : ""}<span>${rich(it.text)}</span></div>`;
  }).join("")}</div>`;
}

function pyramid(b: AnyBlock, d: Dims, t: DesignTokens, ctx: SlideCtx): string {
  const items = (b.items ?? []).slice();
  const n = items.length; // item 0 = top
  // Layers and label rows share one grid: n equal bands of d.h, so every label sits level with its layer.
  const band = d.h / n;
  const pw = Math.min(d.w * 0.46, d.h * 1.1);
  const px = fitPx("x".repeat(Math.round(longest(items))), d.w - pw - 40, band * 0.8, fsPx(t, "l"), 14);
  const gap = Math.min(1.6, 600 / d.h); // % of height between layers
  const poly = items.map((_, i) => {
    const y0 = (i / n) * 100, y1 = ((i + 1) / n) * 100 - (i < n - 1 ? gap : 0);
    const half = (y: number) => (y / 100) * 50;
    return `<polygon points="${n1(50 - half(y0))},${n1(y0)} ${n1(50 + half(y0))},${n1(y0)} ${n1(50 + half(y1))},${n1(y1)} ${n1(50 - half(y1))},${n1(y1)}" fill="${mixAcc(100 - (i * 60) / Math.max(1, n - 1))}"/>`;
  }).join("");
  // Numbers: the apex layer is a triangle, so its number sits at the centroid (2/3 down), not the band middle,
  // and every number is sized to the layer's width at that height so it never pokes out of the shape.
  const nums = items.map((it, i) => {
    const yc = i === 0 ? (2 / 3) / n : (i + 0.5) / n;
    const widthAt = pw * yc; // the triangle's width at relative height yc
    const size = Math.max(12, Math.min(px * 1.1, band * 0.42, widthAt * (i === 0 ? 0.42 : 0.5)));
    return `<span class="pyn" style="top:${n1(yc * 100)}%;font-size:${n1(size)}px;color:${i < n / 2 ? "var(--accent-ink)" : "var(--text)"}">${esc(it.label ?? String(i + 1))}</span>`;
  }).join("");
  void ctx;
  return `<div class="dg-pyr" style="font-size:${n1(px)}px;height:${n1(d.h)}px"><div class="tri" style="width:${n1(pw)}px;height:${n1(d.h)}px"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${poly}</svg>${nums}</div><div class="lbs">${items.map((it) => `<div class="lb" style="height:${n1(band)}px"><b>${rich(it.text)}</b>${it.detail ? `<span>${rich(it.detail)}</span>` : ""}</div>`).join("")}</div></div>`;
}

/** Positions on an ellipse in % (start at the top, clockwise). */
function ring2(n: number, start = -90): { x: number; y: number; a: number }[] {
  return Array.from({ length: n }, (_, i) => { const a = ((start + (360 / n) * i) * Math.PI) / 180; return { x: 50 + 40 * Math.cos(a), y: 50 + 38 * Math.sin(a), a }; });
}

function radial(b: AnyBlock, d: Dims, t: DesignTokens, ctx: SlideCtx, kind: "cycle" | "hub" | "pressure"): string {
  const items = b.items ?? [];
  const n = items.length;
  const pts = ring2(n, kind === "pressure" && n === 3 ? -90 : n === 4 ? -135 : -90);
  const nodeW = clamp(d.w * (n > 4 ? 0.3 : 0.38), 150, 520);
  const nodeH = d.h * (n > 4 ? 0.27 : 0.34);
  const px = fitNode(items, nodeW, nodeH, fsPx(t, "2xl"), 13, 1.9);
  const W = 1000, H = Math.round((1000 * d.h) / d.w);
  const P = (p: { x: number; y: number }) => [n1((p.x / 100) * W), n1((p.y / 100) * H)];
  let lines = "";
  const mid = ["hub", "pressure"].includes(kind);
  if (kind === "cycle") {
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % n];
      const [x1, y1] = P(p), [x2, y2] = P(q);
      const rx = (36 / 100) * W, ry = (34 / 100) * H;
      const f = (x: number, y: number, k: number) => [x + (x2 - x1) * k, y + (y2 - y1) * k];
      const a = f(x1, y1, 0.3), c = f(x1, y1, 0.7);
      void rx; void ry;
      lines += `<path d="M${n1(a[0])},${n1(a[1])} L${n1(c[0])},${n1(c[1])}" stroke="${ACC}" stroke-width="5" fill="none" marker-end="url(#ah${ctx.index})" stroke-linecap="round" opacity=".8"/>`;
    });
  } else {
    pts.forEach((p) => {
      const [x, y] = P(p), cx = W / 2, cy = H / 2;
      const k = 0.34, sx = x + (cx - x) * (kind === "pressure" ? 0.12 : 0.88), sy = y + (cy - y) * (kind === "pressure" ? 0.12 : 0.88);
      const ex = x + (cx - x) * (kind === "pressure" ? 0.78 : 0.2), ey = y + (cy - y) * (kind === "pressure" ? 0.78 : 0.2);
      void k;
      lines += `<path d="M${n1(sx)},${n1(sy)} L${n1(ex)},${n1(ey)}" stroke="${ACC}" stroke-width="6" fill="none" stroke-linecap="round" ${kind === "pressure" ? `marker-end="url(#ah${ctx.index})"` : ""} opacity=".85"/>`;
    });
  }
  const defs = `<defs><marker id="ah${ctx.index}" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${ACC}"/></marker></defs>`;
  const centerLabel = b.label ?? (mid ? "" : "");
  const nodes = items.map((it, i) => `<div class="nd" style="left:${n1(pts[i].x)}%;top:${n1(pts[i].y)}%;width:${n1(nodeW)}px">${chipHtml(it, i, ctx)}<div class="tt">${rich(it.text)}</div>${it.detail ? `<div class="dd">${rich(it.detail)}</div>` : ""}</div>`).join("");
  const center = mid || centerLabel ? `<div class="ct ${kind}" style="width:${n1(Math.min(d.w, d.h) * 0.27)}px;height:${n1(Math.min(d.w, d.h) * 0.27)}px;font-size:${n1(px * 1.15)}px"><span>${rich(centerLabel || "")}</span></div>` : "";
  return `<div class="dg-rad" style="font-size:${n1(px)}px"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${defs}${lines}</svg>${center}${nodes}</div>`;
}

function venn(b: AnyBlock, d: Dims, t: DesignTokens): string {
  const items = (b.items ?? []).slice(0, 3);
  const n = items.length;
  const r = n === 2 ? Math.min(d.h / 2.1, d.w / 3.5) : Math.min(d.h / 3.1, d.w / 3.45);
  const cx = d.w / 2, cy = n === 2 ? d.h / 2 : d.h / 2 + r * 0.17;
  const centres = n === 2 ? [[cx - r * 0.62, cy], [cx + r * 0.62, cy]] : [[cx - r * 0.62, cy + r * 0.32], [cx + r * 0.62, cy + r * 0.32], [cx, cy - r * 0.66]];
  const cols = ["var(--accent)", "var(--c2,var(--text))", "var(--c3,var(--muted))"];
  const px = fitNode(items, r * 1.25, r * 0.9, fsPx(t, "xl"), 13, -1);
  const circles = centres.map((c, i) => `<circle cx="${n1(c[0])}" cy="${n1(c[1])}" r="${n1(r)}" fill="${cols[i]}" fill-opacity=".2" stroke="${cols[i]}" stroke-width="3"/>`).join("");
  const lab = items.map((it, i) => {
    const vx = centres[i][0] - cx, vy = centres[i][1] - (n === 2 ? cy : cy - r * 0.05);
    const len = Math.hypot(vx, vy) || 1;
    const k = n === 2 ? 0.62 : 0.5;
    const x = centres[i][0] + (vx / len) * r * (n === 2 ? 0.34 : k), y = centres[i][1] + (vy / len) * r * (n === 2 ? 0 : k);
    return `<div class="vl" style="left:${n1(x)}px;top:${n1(y)}px;width:${n1(r * 1.1)}px"><b>${rich(it.text)}</b>${it.detail ? `<span>${rich(it.detail)}</span>` : ""}</div>`;
  }).join("");
  const mid = b.label ? `<div class="vc" style="left:${n1(cx)}px;top:${n1(n === 2 ? cy : cy + r * 0.05)}px"><b>${rich(b.label)}</b></div>` : "";
  return `<div class="dg-venn" style="font-size:${n1(px)}px"><svg viewBox="0 0 ${n1(d.w)} ${n1(d.h)}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${circles}</svg>${lab}${mid}</div>`;
}

function matrix(b: AnyBlock, d: Dims, t: DesignTokens, ctx: SlideCtx): string {
  const items = (b.items ?? []).slice(0, 4);
  const px = fitNode(items, d.w / 2 - 70, d.h / 2 - 50, fsPx(t, "xl"), 14, 0.6);
  const q = items.map((it, i) => `<div class="q${i === 1 ? " hi" : ""}">${it.icon ? `<span class="qi">${icon(it.icon, ctx)}</span>` : ""}<div class="tt">${rich(it.text)}</div>${it.detail ? `<div class="dd">${rich(it.detail)}</div>` : ""}</div>`).join("");
  return `<div class="dg-mx" style="font-size:${n1(px)}px"><div class="yl"><span>${esc(b.detail ?? "")}</span></div><div class="qs">${q}</div><div class="xl"><span>${esc(b.label ?? "")}</span></div></div>`;
}

export function renderDiagram(b: AnyBlock, d: Dims, t: DesignTokens, ctx: SlideCtx): string {
  switch (b.variant ?? "flow") {
    case "beforeafter": return beforeAfter(b, d, t);
    case "funnel": return funnel(b, d, t);
    case "pyramid": return pyramid(b, d, t, ctx);
    case "cycle": return radial(b, d, t, ctx, "cycle");
    case "hub": return radial(b, d, t, ctx, "hub");
    case "pressure": return radial(b, d, t, ctx, "pressure");
    case "venn": return venn(b, d, t);
    case "matrix": return matrix(b, d, t, ctx);
    default: return flow(b, d, t, ctx);
  }
}

export const INFOGRAPHIC_CSS = `
/* infographics */
.fb-meter,.fb-diagram{align-items:stretch;justify-content:center}
.fb-meter{align-items:center;text-align:center}
.fb-meter .lbl{margin-top:.5em;font-weight:600;line-height:1.25;color:var(--text)}
.fb-meter .dtl{margin-top:.35em;font-size:var(--fs-s);color:var(--muted);line-height:1.4}
.mt-ring{position:relative;width:var(--sz);height:var(--sz);flex:none}.mt-ring svg{width:100%;height:100%;display:block}
.mt-ring .num,.mt-gauge .num{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-family:var(--font-h);font-weight:var(--wh);letter-spacing:-.03em;color:var(--fg);line-height:1;font-variant-numeric:tabular-nums}
.mt-gauge{position:relative}.mt-gauge svg{width:100%;display:block}.mt-gauge .num{inset:auto 0 0 0;align-items:flex-end;padding-bottom:0}
.mt-bar{width:100%;text-align:left}.mt-bar .hd{display:flex;justify-content:space-between;align-items:baseline;gap:1em;margin-bottom:.45em;font-weight:600}.mt-bar .hd b{font-family:var(--font-h);color:var(--fg);font-size:1.35em}
.mt-bar .trk,.mt-bars .trk{height:.62em;border-radius:99px;background:var(--line);overflow:hidden;position:relative}.mt-bar .trk i,.mt-bars .trk i{display:block;height:100%;border-radius:99px;background:${ACC}}
.mt-bar .dtl{text-align:left}
.mt-bars{width:100%;display:flex;flex-direction:column;justify-content:space-around;height:100%;text-align:left}
.mt-bars .row{display:grid;grid-template-columns:minmax(6em,32%) 1fr auto;gap:.9em;align-items:center}.mt-bars .nm{font-weight:600;line-height:1.2}.mt-bars b{font-family:var(--font-h);color:var(--fg);min-width:3em;text-align:right}
.mt-picto{display:flex;flex-direction:column;align-items:center;gap:.35em}.mt-picto .num{font-family:var(--font-h);font-weight:var(--wh);letter-spacing:-.03em;color:var(--fg);line-height:1}
.mt-picto .gridp{display:grid;gap:.18em;justify-content:center}.mt-picto .gridp span{display:flex;align-items:center;justify-content:center;color:var(--line)}.mt-picto .gridp span.on{color:${ACC}}.mt-picto .gridp svg{width:100%;height:100%}
.dg-flow{display:flex;align-items:stretch;gap:0;height:100%}.dg-flow.col{flex-direction:column}
.dg-flow .nd,.dg-ba .pn{flex:1 1 0;min-width:0;background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:.9em 1em;display:flex;flex-direction:column;justify-content:center;gap:.35em}
.dg-flow .nd.last{background:var(--accent);border-color:transparent;--text:var(--accent-ink);--muted:color-mix(in srgb,var(--accent-ink) 78%,transparent);color:var(--accent-ink)}
.dg-flow .gchip{display:inline-flex;align-items:center;justify-content:center;width:2.1em;height:2.1em;border-radius:50%;background:var(--soft);color:${ACC};font-size:1em;flex:none}.dg-flow .nd.last .gchip{background:color-mix(in srgb,var(--accent-ink) 18%,transparent);color:var(--accent-ink)}
.dg-flow .gchip b{font-size:.8em}.dg-flow .gchip svg{width:1.15em;height:1.15em}
.dg-flow .tt,.dg-ba .tt,.dg-rad .tt{font-family:var(--font-h);font-weight:var(--wh);line-height:1.1;font-size:1.12em;color:var(--text)}.dg-flow .dd,.dg-ba .dd,.dg-rad .dd{font-size:.8em;line-height:1.35;color:var(--muted)}
.dg-flow .nd.last .tt{color:var(--accent-ink)}
.dg-flow.col .nd{flex-direction:row;align-items:center;gap:.8em}.dg-flow .tx{display:flex;flex-direction:column;gap:.3em;min-width:0}.arw{flex:none;width:56px;align-self:center}.dg-flow.col .arw{width:44px;height:44px}.dg-ba .arw{width:90px}
.dg-ba .pn.from{background:transparent;border:2px dashed var(--line)}.dg-ba{display:flex;align-items:stretch;height:100%}
.dg-ba .pn .tag{align-self:flex-start;font-size:.55em;font-weight:700;letter-spacing:.14em;text-transform:uppercase;padding:.35em .8em;border-radius:99px;background:var(--soft);color:${ACC}}
.dg-ba .pn.to{background:var(--accent);border-color:transparent;--text:var(--accent-ink);--muted:color-mix(in srgb,var(--accent-ink) 78%,transparent)}.dg-ba .pn.to .tt{color:var(--accent-ink)}.dg-ba .pn.to .tag{background:color-mix(in srgb,var(--accent-ink) 18%,transparent);color:var(--accent-ink)}
.dg-ba .pn.from{background:transparent;border-style:dashed}.dg-ba .pn .tt{font-size:1.5em}
.dg-funnel{display:flex;flex-direction:column;align-items:center;gap:8px;height:100%}
.dg-funnel .ly{display:flex;align-items:center;justify-content:center;gap:.7em;border-radius:12px;padding:0 1em;font-weight:600;line-height:1.15;text-align:center;overflow:hidden}.dg-funnel .ly b{font-family:var(--font-h);font-size:1.3em}
.dg-pyr{display:flex;align-items:stretch;gap:2.2em;height:100%}.dg-pyr .tri{position:relative;flex:none}.dg-pyr .tri svg{position:absolute;inset:0;width:100%;height:100%;display:block}
.dg-pyr .pyn{position:absolute;left:50%;transform:translate(-50%,-50%);font-family:var(--font-h);font-weight:700;line-height:1}
.dg-pyr .lbs{flex:1;min-width:0;display:flex;flex-direction:column;gap:0;justify-content:flex-start}.dg-pyr .lb{box-sizing:border-box;display:flex;flex-direction:column;justify-content:center;border-bottom:1px solid var(--line);line-height:1.2;padding-left:.2em}.dg-pyr .lb:last-child{border-bottom:0}.dg-pyr .lb b{font-family:var(--font-h);font-weight:var(--wh)}.dg-pyr .lb span{font-size:.8em;color:var(--muted)}
.dg-rad{position:relative;width:100%;height:100%}.dg-rad>svg{position:absolute;inset:0;width:100%;height:100%}
.dg-rad .nd{position:absolute;transform:translate(-50%,-50%);background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:.8em .9em;display:flex;flex-direction:column;align-items:center;text-align:center;gap:.3em;backdrop-filter:none}
.dg-rad .gchip{display:inline-flex;align-items:center;justify-content:center;width:2em;height:2em;border-radius:50%;background:var(--soft);color:${ACC}}.dg-rad .gchip svg{width:1.1em;height:1.1em}.dg-rad .gchip b{font-size:.8em}
.dg-rad .ct{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);border-radius:50%;display:flex;align-items:center;justify-content:center;text-align:center;font-family:var(--font-h);font-weight:var(--wh);line-height:1.1;background:var(--accent);color:var(--accent-ink);padding:1em;box-shadow:0 0 0 .6em var(--soft)}
.dg-venn{position:relative;width:100%;height:100%}.dg-venn>svg{position:absolute;inset:0;width:100%;height:100%}
.dg-venn .vl{position:absolute;transform:translate(-50%,-50%);text-align:center;display:flex;flex-direction:column;gap:.2em;line-height:1.15}.dg-venn .vl b{font-family:var(--font-h);font-weight:var(--wh);font-size:1.15em}.dg-venn .vl span{font-size:.8em;color:var(--muted)}
.dg-venn .vc{position:absolute;transform:translate(-50%,-50%);text-align:center;font-family:var(--font-h);font-weight:700;color:var(--accent-ink);background:var(--accent);padding:.3em .7em;border-radius:99px;font-size:.78em;line-height:1.1;white-space:nowrap;box-shadow:0 0 0 .3em var(--bg-solid)}
.dg-mx{display:grid;grid-template-columns:auto 1fr;grid-template-rows:1fr auto;gap:.6em;height:100%}
.dg-mx .qs{grid-column:2;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:12px}
.dg-mx .q{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:.8em 1em;display:flex;flex-direction:column;justify-content:center;gap:.3em}.dg-mx .q.hi{background:var(--accent);border-color:transparent;--text:var(--accent-ink);--muted:color-mix(in srgb,var(--accent-ink) 78%,transparent)}.dg-mx .q.hi .tt{color:var(--accent-ink)}
.dg-mx .tt{font-family:var(--font-h);font-weight:var(--wh);font-size:1.12em;line-height:1.1;color:var(--text)}.dg-mx .dd{font-size:.8em;line-height:1.35;color:var(--muted)}.dg-mx .qi{color:${ACC};font-size:1.3em;display:flex}.dg-mx .qi svg{width:1em;height:1em}
.dg-mx .yl{grid-row:1;writing-mode:vertical-rl;transform:rotate(180deg);text-align:center;font-size:.62em;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--muted)}
.dg-mx .xl{grid-column:2;text-align:center;font-size:.62em;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--muted)}
`;
