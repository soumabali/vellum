import type { z } from "zod";
import type { ChartSchema } from "../document";
import type { DesignTokens } from "../tokens";
import { esc, fmtNum } from "./util";

type Chart = z.infer<typeof ChartSchema>;

/** Native SVG charts: zero JS, crisp at any scale, animated with CSS when the slide becomes active. */
export function svgChart(chart: Chart, t: DesignTokens, w = 1000, h = 620): string {
  switch (chart.type) {
    case "donut": return donut(chart, t, w, h);
    case "hbar": return hbar(chart, t, w, h);
    case "line": case "area": return line(chart, t, w, h, chart.type === "area");
    default: return bar(chart, t, w, h);
  }
}

const color = (i: number) => `var(--c${(i % 6) + 1})`;
const unit = (c: Chart, v: number) => `${fmtNum(v)}${c.unit ?? ""}`;

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

function legend(c: Chart) {
  if (c.series.length < 2) return "";
  return `<div class="legend">${c.series.map((s, i) => `<span><i style="background:${color(i)}"></i>${esc(s.name)}</span>`).join("")}</div>`;
}

function grid(t: DesignTokens, x0: number, x1: number, y0: number, y1: number, max: number, c: Chart) {
  const steps = 4;
  let g = "";
  for (let i = 0; i <= steps; i++) {
    const y = y1 - ((y1 - y0) * i) / steps;
    if (t.charts.gridlines || i === 0) g += `<line class="gl${i === 0 ? " base" : ""}" x1="${x0}" x2="${x1}" y1="${y}" y2="${y}"/>`;
    if (t.charts.gridlines) g += `<text class="ax" x="${x0 - 14}" y="${y + 7}" text-anchor="end">${esc(unit(c, (max * i) / steps))}</text>`;
  }
  return g;
}

function bar(c: Chart, t: DesignTokens, w: number, h: number) {
  const padL = t.charts.gridlines ? 90 : 20, padB = 64, padT = 40;
  const x0 = padL, x1 = w - 10, y0 = padT, y1 = h - padB;
  const all = c.series.flatMap((s) => s.values);
  const max = niceMax(Math.max(...all, 0));
  const n = c.labels.length, k = c.series.length;
  const band = (x1 - x0) / n;
  const gw = band * (t.charts.style === "minimal" ? 0.5 : 0.66);
  const bw = gw / k;
  const rx = t.charts.style === "soft" ? Math.min(14, bw / 2) : t.charts.style === "minimal" ? 2 : Math.min(6, bw / 4);
  let bars = "", labels = "", vals = "";
  c.labels.forEach((lab, i) => {
    const gx = x0 + band * i + (band - gw) / 2;
    c.series.forEach((s, j) => {
      const v = s.values[i] ?? 0;
      const bh = ((y1 - y0) * Math.max(v, 0)) / max;
      const x = gx + bw * j + (k > 1 ? 3 : 0), bwi = bw - (k > 1 ? 6 : 0);
      const dim = k === 1 && c.highlight != null && c.highlight !== i;
      const fill = k === 1 ? (dim ? "color-mix(in srgb, var(--c1) 32%, transparent)" : "var(--c1)") : color(j);
      bars += `<rect class="bar" style="--i:${i * k + j}" x="${x.toFixed(1)}" y="${(y1 - bh).toFixed(1)}" width="${bwi.toFixed(1)}" height="${bh.toFixed(1)}" rx="${rx}" fill="${fill}"/>`;
      if (t.charts.showValues && (k === 1 || n <= 6)) vals += `<text class="val${dim ? " dim" : ""}" style="--i:${i * k + j}" x="${(x + bwi / 2).toFixed(1)}" y="${(y1 - bh - 14).toFixed(1)}" text-anchor="middle">${esc(unit(c, v))}</text>`;
    });
    labels += `<text class="lab" x="${(x0 + band * i + band / 2).toFixed(1)}" y="${y1 + 42}" text-anchor="middle">${esc(lab)}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img">${grid(t, x0, x1, y0, y1, max, c)}${bars}${vals}${labels}</svg>${legend(c)}`;
}

function hbar(c: Chart, t: DesignTokens, w: number, h: number) {
  const s = c.series[0];
  const n = c.labels.length;
  const max = niceMax(Math.max(...s.values, 0));
  const labW = 260, x0 = labW, x1 = w - 120;
  const row = Math.min(84, (h - 20) / n), bh = row * (t.charts.style === "minimal" ? 0.32 : 0.56);
  const rx = t.charts.style === "soft" ? bh / 2 : t.charts.style === "minimal" ? 2 : 6;
  const top = (h - row * n) / 2;
  let out = "";
  c.labels.forEach((lab, i) => {
    const v = s.values[i] ?? 0;
    const y = top + row * i + (row - bh) / 2;
    const bw = ((x1 - x0) * Math.max(v, 0)) / max;
    const dim = c.highlight != null && c.highlight !== i;
    out += `<text class="lab" x="${x0 - 24}" y="${(y + bh / 2 + 9).toFixed(1)}" text-anchor="end">${esc(lab)}</text>`;
    out += `<rect class="track" x="${x0}" y="${y.toFixed(1)}" width="${x1 - x0}" height="${bh.toFixed(1)}" rx="${rx}"/>`;
    out += `<rect class="bar h" style="--i:${i}" x="${x0}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${rx}" fill="${dim ? "color-mix(in srgb, var(--c1) 35%, transparent)" : color(c.highlight == null ? 0 : 0)}"/>`;
    out += `<text class="val" style="--i:${i}" x="${(x0 + bw + 18).toFixed(1)}" y="${(y + bh / 2 + 9).toFixed(1)}">${esc(unit(c, v))}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img">${out}</svg>`;
}

function line(c: Chart, t: DesignTokens, w: number, h: number, area: boolean) {
  const padL = t.charts.gridlines ? 90 : 30, padB = 64, padT = 50;
  const x0 = padL + 40, x1 = w - 40, y0 = padT, y1 = h - padB;
  const max = niceMax(Math.max(...c.series.flatMap((s) => s.values), 0));
  const n = c.labels.length;
  const X = (i: number) => (n === 1 ? (x0 + x1) / 2 : x0 + ((x1 - x0) * i) / (n - 1));
  const Y = (v: number) => y1 - ((y1 - y0) * Math.max(v, 0)) / max;
  let paths = "", defs = "", dots = "";
  c.series.forEach((s, j) => {
    const pts = s.values.map((v, i) => [X(i), Y(v)] as const);
    const d = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
    if (area) {
      defs += `<linearGradient id="ga${j}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${color(j)}" stop-opacity=".45"/><stop offset="1" stop-color="${color(j)}" stop-opacity="0"/></linearGradient>`;
      paths += `<path class="area" d="${d}L${X(pts.length - 1).toFixed(1)},${y1}L${X(0).toFixed(1)},${y1}Z" fill="url(#ga${j})"/>`;
    }
    paths += `<path class="line" pathLength="1" d="${d}" stroke="${color(j)}" stroke-width="${t.charts.style === "bold" ? 7 : 5}"/>`;
    pts.forEach(([x, y], i) => {
      const last = i === pts.length - 1;
      dots += `<circle class="dot" style="--i:${i}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${last ? 11 : 6}" fill="${last ? color(j) : "var(--bg-solid)"}" stroke="${color(j)}" stroke-width="4"/>`;
      if (t.charts.showValues && (last || (c.series.length === 1 && n <= 8))) dots += `<text class="val${last ? " strong" : ""}" style="--i:${i}" x="${x.toFixed(1)}" y="${(y - 24).toFixed(1)}" text-anchor="middle">${esc(unit(c, s.values[i]))}</text>`;
    });
  });
  const labels = c.labels.map((l, i) => `<text class="lab" x="${X(i).toFixed(1)}" y="${y1 + 42}" text-anchor="middle">${esc(l)}</text>`).join("");
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img"><defs>${defs}</defs>${grid(t, padL, x1, y0, y1, max, c)}${paths}${dots}${labels}</svg>${legend(c)}`;
}

function donut(c: Chart, _t: DesignTokens, w: number, h: number) {
  const vals = c.series[0].values.map((v) => Math.max(0, v));
  const total = vals.reduce((a, b) => a + b, 0) || 1;
  const size = Math.min(h, w * 0.55), r = size / 2 - 40, cx = size / 2, cy = size / 2;
  const circ = 2 * Math.PI * r;
  let acc = 0, arcs = "";
  vals.forEach((v, i) => {
    const frac = v / total;
    arcs += `<circle class="arc" style="--i:${i};--len:${(frac * circ).toFixed(1)};--circ:${circ.toFixed(1)}" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color(i)}" stroke-width="64"
      stroke-dasharray="${Math.max(frac * circ - 4, 0).toFixed(1)} ${circ.toFixed(1)}" stroke-dashoffset="${(-acc * circ).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"/>`;
    acc += frac;
  });
  const top = vals.indexOf(Math.max(...vals));
  const center = `<text class="donut-v" x="${cx}" y="${cy + 10}" text-anchor="middle">${Math.round((vals[top] / total) * 100)}%</text><text class="donut-l" x="${cx}" y="${cy + 58}" text-anchor="middle">${esc(c.labels[top])}</text>`;
  const legendRows = c.labels.map((l, i) => `<li class="a" style="--d:${i + 2}"><i style="background:${color(i)}"></i><span>${esc(l)}</span><b>${Math.round(((vals[i] ?? 0) / total) * 100)}%</b></li>`).join("");
  return `<div class="donut-wrap"><svg class="chart donut" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img">${arcs}${center}</svg><ul class="donut-legend">${legendRows}</ul></div>`;
}
