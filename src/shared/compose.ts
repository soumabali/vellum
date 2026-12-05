import { BLOCK_SPECS, GRID_COLS, GRID_ROWS, SIZES, estimateHeight, gridMetrics, type Block, type BlockType } from "./freeform";
import type { DesignTokens } from "./tokens";

/**
 * Composition layer for freeform slides.
 *
 *  - `arrangeBlocks`: a slide may name an arrangement ("hero", "split", "cards", "bento") and list its blocks in
 *    reading order WITHOUT col/row/w/h; the engine places them on the 12x8 grid with equal columns, aligned edges
 *    and vertical centring. A model cannot produce an unbalanced slide this way.
 *  - `balanceBlocks`: a conservative pass over any placed slide (also stored ones, at render time): equal sibling
 *    cards, a shared right margin, and vertically centred clusters / compositions.
 */
export const ARRANGEMENTS = ["hero", "split", "cards", "bento"] as const;
export type Arrangement = (typeof ARRANGEMENTS)[number];

type B = Block;
const DECOR = new Set<BlockType>(["shape", "divider", "spacer"]);
const TILE = new Set<BlockType>(["card", "image", "stat", "chart", "list", "steps", "quote"]);
const placed = (b: B) => [b.col, b.row, b.w, b.h].every((n) => typeof n === "number");
const isDecor = (b: B) => DECOR.has(b.type as BlockType);
const isHead = (b: B) => b.type === "heading" || b.type === "badge" || b.type === "button" || b.type === "text";
const clamp = (n: number, a: number, c: number) => Math.min(c, Math.max(a, n));

/** Visual blocks have no text height: they want a natural share of the canvas. */
function visualRows(b: B, wCols: number): number | undefined {
  switch (b.type) {
    case "chart": case "image": return wCols >= 6 ? 4 : 3;
    case "meter": return b.variant === "bar" ? 2 : b.variant === "bars" ? clamp(Math.ceil(((b.items?.length ?? 3) * 0.8)), 3, 6) : 4;
    case "diagram": {
      const v = b.variant ?? "flow";
      if (v === "flow") return b.direction === "column" ? clamp((b.items?.length ?? 3) * 1.2, 3, 7) : 2;
      if (v === "beforeafter") return 3;
      if (v === "funnel" || v === "pyramid") return 4;
      return 5;
    }
    default: return undefined;
  }
}

function rowsFor(b: B, wCols: number, t: DesignTokens, density?: string, min = 1) {
  const vr = visualRows(b, wCols);
  if (vr !== undefined) return clamp(Math.ceil(vr), min, GRID_ROWS);
  const g = gridMetrics(t, density);
  const need = estimateHeight(b, wCols * g.colW + (wCols - 1) * g.gap, t);
  return clamp(Math.ceil((need + g.gap * 0.5) / (g.rowH + g.gap)), min, GRID_ROWS);
}
const place = (b: B, col: number, row: number, w: number, h: number) => { b.col = col; b.row = row; b.w = w; b.h = h; };

/** Stacks blocks in one column band; returns rows used. */
function stack(items: B[], col: number, w: number, row: number, t: DesignTokens, density?: string): number {
  let r = row;
  for (const b of items) {
    const h = rowsFor(b, w, t, density);
    place(b, col, r, w, h);
    r += h;
  }
  return r - row;
}

function distribute(n: number, total: number): number[] {
  const base = Math.floor(total / n);
  let extra = total - base * n;
  return Array.from({ length: n }, () => base + (extra-- > 0 ? 1 : 0));
}

/** Grid of equal tiles inside rows [r0, r0+rows) and cols [c0, c0+cols). */
function tileGrid(tiles: B[], c0: number, cols: number, r0: number, rows: number) {
  const n = tiles.length;
  if (!n) return;
  const perRow = n <= 4 ? n : n === 5 || n === 6 ? 3 : 4;
  const lines: B[][] = [];
  if (n === 5) lines.push(tiles.slice(0, 3), tiles.slice(3));
  else for (let i = 0; i < n; i += perRow) lines.push(tiles.slice(i, i + perRow));
  const hs = distribute(lines.length, rows);
  let r = r0;
  lines.forEach((line, li) => {
    const ws = distribute(line.length, cols);
    let c = c0;
    line.forEach((b, i) => { place(b, c, r, ws[i], hs[li]); c += ws[i]; });
    r += hs[li];
  });
}

/** Steps the largest type down (never below xl for headings / s for text) until the stack fits maxRows. */
function fitHead(head: B[], w: number, maxRows: number, t: DesignTokens, density: string | undefined, notes: string[]) {
  const sum = () => head.reduce((s, b) => s + rowsFor(b, w, t, density), 0);
  for (let i = 0; i < 14 && sum() > maxRows; i++) {
    const sz = (b: B) => SIZES.indexOf((b.size ?? BLOCK_SPECS[b.type as BlockType].defaultSize ?? "m") as (typeof SIZES)[number]);
    const cand = head.filter((b) => (b.type === "heading" && sz(b) > SIZES.indexOf("xl")) || (b.type === "text" && sz(b) > SIZES.indexOf("s"))).sort((a, c) => sz(c) - sz(a))[0];
    if (!cand) break;
    cand.size = SIZES[sz(cand) - 1];
    notes.push(`arrange: ${cand.type} stepped down to ${cand.size} to fit`);
  }
}

export function arrangeBlocks(blocks: B[], arrange: Arrangement | undefined, t: DesignTokens, density: string | undefined, notes: string[] = []): B[] {
  if (!arrange) return blocks;
  const out = blocks.map((b) => ({ ...b }));
  const todo = out.filter((b) => !placed(b) && !isDecor(b));
  if (!todo.length) return out;
  const fixed = out.some((b) => placed(b) && !isDecor(b));
  if (fixed) return out; // mixed: explicit placement wins, the rest is placed by the generic fallback
  let k = 0;
  while (k < todo.length && isHead(todo[k])) k++;
  const head = todo.slice(0, k), tiles = todo.slice(k);
  const images = tiles.filter((b) => b.type === "image");
  const shapes = out.filter((b) => isDecor(b) && !placed(b));
  shapes.forEach((s) => { if (s.type === "shape") place(s, 9, 1, 4, 5); else place(s, 1, 1, GRID_COLS, 1); });
  const headW = (cols: number) => cols;
  const finish = (used: number, offsetBase = 1) => offsetBase + Math.max(0, Math.floor((GRID_ROWS - used) / 2));

  if (arrange === "hero") {
    const side = images[0];
    const rest = tiles.filter((b) => b !== side);
    const w = side ? 7 : shapes.length ? 8 : 9;
    fitHead(head, w, rest.length ? GRID_ROWS - 3 : GRID_ROWS - 1, t, density, notes);
    // header rows, then a row of small tiles (stats, buttons...)
    const hRows = head.reduce((s, b) => s + rowsFor(b, headW(w), t, density), 0);
    const tRows = rest.length ? clamp(Math.max(...rest.map((b) => rowsFor(b, Math.min(4, Math.floor(GRID_COLS / rest.length)), t, density, 2))), 2, 3) : 0;
    const total = Math.min(GRID_ROWS, hRows + tRows);
    const r0 = finish(total);
    stack(head, 1, w, r0, t, density);
    if (rest.length) tileGrid(rest, 1, Math.min(GRID_COLS, rest.length * 4), r0 + hRows, tRows);
    if (side) place(side, 8, 1, 5, GRID_ROWS);
  } else if (arrange === "split") {
    const left = head;
    const right = tiles;
    const lw = 6;
    fitHead(left, lw, GRID_ROWS - 1, t, density, notes);
    const lRows = Math.min(GRID_ROWS, left.reduce((s, b) => s + rowsFor(b, lw - 0, t, density), 0));
    stack(left, 1, lw, finish(lRows), t, density);
    if (right.length) {
      const n = right.length;
      const total = n === 1 ? 6 : n === 2 ? 6 : n === 3 ? 6 : 8;
      const r0 = finish(total);
      if (n >= 4) tileGrid(right, 7, 6, r0, total);
      else { const hs = distribute(n, total); let r = r0; right.forEach((b, i) => { place(b, 7, r, 6, hs[i]); r += hs[i]; }); }
    }
  } else {
    // cards / bento: header across the top, tiles fill the rest
    const w = shapes.length ? 8 : 10;
    fitHead(head, w, tiles.length ? GRID_ROWS - 4 : GRID_ROWS - 1, t, density, notes);
    const hRows = head.reduce((s, b) => s + rowsFor(b, headW(w), t, density), 0);
    const room = Math.max(3, GRID_ROWS - hRows);
    const need = tiles.length ? Math.max(...tiles.map((b) => rowsFor(b, Math.floor(GRID_COLS / Math.min(tiles.length, 3)), t, density, 2))) : 0;
    // a single band of tiles: give it its content height plus air, never more than the room
    const bandRows = (n: number) => (n <= 4 ? 1 : 2);
    const tRows = tiles.length ? clamp(need * bandRows(tiles.length) + (tiles.length > 4 ? 0 : 1), 3, room) : 0;
    const total = Math.min(GRID_ROWS, hRows + tRows);
    const r0 = finish(total);
    stack(head, 1, w, r0, t, density);
    const tr = r0 + hRows;
    if (arrange === "bento" && tiles.length >= 2 && tiles.length <= 5) {
      const [big, ...small] = tiles;
      const bigW = small.length === 1 ? 7 : 6;
      place(big, 1, tr, bigW, tRows);
      if (small.length <= 3) { const hs = distribute(small.length, tRows); let r = tr; small.forEach((b, i) => { place(b, bigW + 1, r, GRID_COLS - bigW, hs[i]); r += hs[i]; }); }
      else tileGrid(small, bigW + 1, GRID_COLS - bigW, tr, tRows);
    } else tileGrid(tiles, 1, GRID_COLS, tr, tRows);
  }
  for (const b of out) if (placed(b) && b.row! + b.h! - 1 > GRID_ROWS) { b.row = Math.max(1, Math.min(b.row!, GRID_ROWS - b.h! + 1)); b.h = Math.min(b.h!, GRID_ROWS - b.row! + 1); }
  notes.push(`arranged as "${arrange}" (${head.length} header blocks, ${tiles.length} tiles)`);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Balance pass
// ---------------------------------------------------------------------------------------------
const rect = (b: B) => ({ c0: b.col!, c1: b.col! + b.w! - 1, r0: b.row!, r1: b.row! + b.h! - 1 });
const overlapsRows = (a: B, c: B) => rect(a).r0 <= rect(c).r1 && rect(c).r0 <= rect(a).r1;
const overlapsCols = (a: B, c: B) => rect(a).c0 <= rect(c).c1 && rect(c).c0 <= rect(a).c1;
const isSurface = (b: B) => b.type === "card" || b.type === "image";
const isBackDecor = (b: B) => isDecor(b) && (b.layer === "back" || b.type === "shape" || b.type === "divider");

/** Conservative rebalancing of a placed slide. Pure; returns new blocks (same order). */
/** Sibling cards with the same structure get the same type sizes (the largest one any of them chose). */
function harmonize(cards: B[]) {
  if (cards.length < 2 || cards.some((c) => c.type !== "card" || !c.blocks?.length)) return;
  const n = cards[0].blocks!.length;
  if (cards.some((c) => c.blocks!.length !== n)) return;
  for (let i = 0; i < n; i++) {
    const kids = cards.map((c) => c.blocks![i] as B);
    if (kids.some((k) => k.type !== kids[0].type || k.variant !== kids[0].variant)) continue;
    if (!["heading", "text", "icon", "stat"].includes(kids[0].type as string)) continue;
    const sz = (k: B) => (k.size ?? BLOCK_SPECS[k.type as BlockType].defaultSize ?? "m") as (typeof SIZES)[number];
    const max = kids.map(sz).sort((a, b) => SIZES.indexOf(b) - SIZES.indexOf(a))[0];
    if (kids.every((k) => sz(k) === max)) continue;
    cards.forEach((c) => { c.blocks = c.blocks!.map((k, j) => (j === i ? { ...k, size: max } : k)) as B["blocks"]; });
  }
}

export function balanceBlocks(blocks: B[], notes: string[] = []): B[] {
  const out = blocks.map((b) => ({ ...b }));
  const content = out.filter((b) => placed(b) && !isBackDecor(b));
  if (content.length < 2) return out;

  // 1) sibling cards: same type, side by side, nearly the same size -> identical size, aligned top
  const tiles = content.filter(isSurface);
  const seen = new Set<B>();
  for (const a of tiles) {
    if (seen.has(a)) continue;
    const band = tiles.filter((c) => !seen.has(c) && c.type === a.type && overlapsRows(a, c) && Math.abs(c.h! - a.h!) <= 1 && Math.abs(c.w! - a.w!) <= 1 && Math.abs(c.row! - a.row!) <= 1);
    if (band.length < 2 || band.some((c, i) => band.slice(0, i).some((d) => overlapsCols(c, d)))) continue;
    band.forEach((c) => seen.add(c));
    const h = Math.max(...band.map((c) => c.h!)), row = Math.min(...band.map((c) => c.row!));
    const free = (c: B) => row + h - 1 <= GRID_ROWS && !content.some((o) => o !== c && !band.includes(o) && isSurface(o) === false && overlapsCols(c, o) && o.row! <= row + h - 1 && o.row! + o.h! - 1 >= row && o.row! > c.row!);
    if (band.every(free)) { band.forEach((c) => { c.row = row; c.h = h; }); }
    const sorted = band.slice().sort((x, y) => x.col! - y.col!);
    const contiguous = sorted.every((c, i) => i === 0 || c.col! === sorted[i - 1].col! + sorted[i - 1].w!);
    if (contiguous && sorted.length > 1) {
      const span = sorted[sorted.length - 1].col! + sorted[sorted.length - 1].w! - sorted[0].col!;
      const base = Math.floor(span / sorted.length);
      if (span % sorted.length === 0 || Math.max(...sorted.map((c) => c.w!)) - Math.min(...sorted.map((c) => c.w!)) <= 1) {
        let extra = span - base * sorted.length, col = sorted[0].col!;
        sorted.forEach((c) => { c.col = col; c.w = base + (extra-- > 0 ? 1 : 0); col += c.w; });
      }
    }
  }
  // stacked cards in one column band: same width and left edge
  for (const a of tiles) {
    const col = tiles.filter((c) => c !== a && c.type === a.type && overlapsCols(a, c) && !overlapsRows(a, c) && Math.abs(c.col! - a.col!) <= 1);
    if (!col.length) continue;
    const group = [a, ...col];
    const c0 = Math.min(...group.map((c) => c.col!)), c1 = Math.max(...group.map((c) => c.col! + c.w! - 1));
    const blocked = content.some((o) => !group.includes(o) && group.some((g) => g.row! <= o.row! + o.h! - 1 && o.row! <= g.row! + g.h! - 1 && c0 <= o.col! + o.w! - 1 && o.col! <= c1));
    if (!blocked) group.forEach((c) => { c.col = c0; c.w = c1 - c0 + 1; });
  }
  // ... and the same height, re-stacked (shifted up when the stack would run off the bottom)
  const done = new Set<B>();
  for (const a of tiles) {
    if (done.has(a)) continue;
    const grp = tiles.filter((c) => c.type === a.type && c.col === a.col && c.w === a.w).sort((x, y) => x.row! - y.row!);
    grp.forEach((g) => done.add(g));
    if (grp.length < 2) continue;
    const hs = grp.map((g) => g.h!);
    const hMax = Math.max(...hs);
    if (hMax === Math.min(...hs) || hMax - Math.min(...hs) > 2) continue;
    const gap = grp.slice(1).map((g, i) => g.row! - (grp[i].row! + grp[i].h!));
    if (gap.some((x) => x < 0 || x > 1)) continue;
    const g0 = Math.max(0, ...gap);
    const total = grp.length * hMax + g0 * (grp.length - 1);
    if (total > GRID_ROWS) continue;
    const start = Math.max(1, Math.min(grp[0].row!, GRID_ROWS - total + 1));
    const c0 = grp[0].col!, c1 = c0 + grp[0].w! - 1;
    const r0 = start, r1 = start + total - 1;
    const others = content.filter((o) => !grp.includes(o) && o.col! <= c1 && c0 <= o.col! + o.w! - 1 && o.row! <= r1 && r0 <= o.row! + o.h! - 1);
    if (others.length) continue;
    grp.forEach((g, i) => { g.h = hMax; g.row = start + i * (hMax + g0); });
  }

  // 2) shared right margin: content starts at col 1 but the right-most blocks stop at col 10-11 -> extend them
  const live = out.filter((b) => placed(b) && !isBackDecor(b));
  const minCol = Math.min(...live.map((b) => b.col!)), maxEnd = Math.max(...live.map((b) => b.col! + b.w! - 1));
  if (minCol === 1 && (maxEnd === 11 || maxEnd === 10) && live.some((b) => b.col! + b.w! - 1 < maxEnd)) {
    const edge = live.filter((b) => b.col! + b.w! - 1 === maxEnd && (isSurface(b) || b.type === "stat" || b.type === "chart"));
    for (const b of edge) b.w = GRID_COLS - b.col! + 1;
    if (edge.length) notes.push(`extended ${edge.length} block(s) to the right margin`);
  }

  // 3) cluster centring: two clusters in disjoint column ranges -> centre the shorter one against the taller one
  const cl = out.filter((b) => placed(b) && !isBackDecor(b)).sort((a, c) => a.col! - c.col!);
  const clusters: B[][] = [];
  for (const b of cl) {
    const last = clusters[clusters.length - 1];
    if (last && b.col! <= Math.max(...last.map((x) => x.col! + x.w! - 1))) last.push(b); else clusters.push([b]);
  }
  const ext = (c: B[]) => [Math.min(...c.map((b) => b.row!)), Math.max(...c.map((b) => b.row! + b.h! - 1))];
  if (clusters.length === 2) {
    const [a, c] = clusters;
    const [a0, a1] = ext(a), [c0, c1] = ext(c);
    const ha = a1 - a0 + 1, hc = c1 - c0 + 1;
    const [small, big, s0, b0, b1] = ha < hc ? [a, c, a0, c0, c1] : [c, a, c0, a0, a1];
    const hs = Math.min(ha, hc), hb = Math.max(ha, hc);
    // only text clusters move (cards define the composition); never push past the grid
    const textOnly = small.every((b) => !isSurface(b));
    const shift = Math.floor((hb - hs) / 2) - (s0 - b0);
    if (textOnly && hb - hs >= 2 && shift > 0 && small.every((b) => b.row! + b.h! - 1 + shift <= GRID_ROWS)) {
      small.forEach((b) => { b.row = b.row! + shift; });
      notes.push(`centred a text column against its neighbour (${shift} row${shift === 1 ? "" : "s"})`);
    }
    void big; void b1;
  } else {
    // 4) whole composition: centre vertically when the free rows above and below differ by 2+ (header-and-grid slides stay put)
    const [r0, r1] = ext(out.filter((b) => placed(b) && !isBackDecor(b)));
    const top = r0 - 1, bottom = GRID_ROWS - r1;
    const shift = Math.floor((bottom - top) / 2);
    if (Math.abs(bottom - top) >= 2 && shift !== 0) {
      out.filter((b) => placed(b) && !isBackDecor(b)).forEach((b) => { b.row = b.row! + shift; });
      notes.push(`centred the composition vertically (${shift > 0 ? "down" : "up"} ${Math.abs(shift)})`);
    }
  }
  // equal-sized sibling cards (same row band or same column stack) share type sizes
  const cardsAll = out.filter((b) => b.type === "card" && placed(b));
  const seenC = new Set<B>();
  for (const a of cardsAll) {
    if (seenC.has(a)) continue;
    const grp = cardsAll.filter((c) => c.w === a.w && c.h === a.h && (c.row === a.row || c.col === a.col));
    grp.forEach((g) => seenC.add(g));
    harmonize(grp);
  }
  return out;
}
