// Pure unit checks (no server, no DB): examples, showcase deck, repair, migration, validation messages.
//   npm run test:unit
import fs from "node:fs";
import { LAYOUT_EXAMPLES, FREEFORM_EXAMPLES } from "../src/shared/examples";
import { buildValidSlide, parseModelResponse, applyPatch, applyFallbacks, PatchError } from "../src/shared/patch";
import { gridMetrics, estimateHeight } from "../src/shared/freeform";
import { composeReply } from "../src/worker/ai/summary";
import { wantsRedesignAll, wantsWholeDeck, focusSlides } from "../src/worker/ai/context";
import { inlinableRemoteUrl, inlineDeckHtml, toDataUri, withPrintScript, PRINT_CSP } from "../src/worker/services/export";
import { DocumentSchema, LAYOUT_IDS, migrateDocument, emptyDocument } from "../src/shared/document";
import { DESIGN_PRESETS, normalizeTokens } from "../src/shared/tokens";
import { buildSystemPrefix } from "../src/worker/ai/prompt";
import { extractDesign, heuristicProposal, heuristicInsight, normalizeColor, toPx, closestFont } from "../src/shared/ingest";
import { DesignTokensSchema } from "../src/shared/tokens";
import { makeSlug, newShortId, slugBase } from "../src/worker/services/presentations";
import { shareMeta } from "../src/worker/services/public";
import { contentCsp } from "../src/content/index";
import { htmlToOutline } from "../src/worker/services/uploads";
import { renderDeck } from "../src/shared/render/index";
import { resolveTheme, readPref } from "../src/client/theme/theme";
import { applyTokensPatch, applyRulesPatch, TokensPatchSchema, RulesPatchSchema, validateDesignSystem, contrast } from "../src/shared/dsSchema";
import { MAX_MESSAGE_CHARS, messageLengthError, messageTooLong } from "../src/shared/chatLimits";
import { buildMessages } from "../src/worker/ai/context";
import { guidelines, GUIDELINE_TOPICS } from "../src/shared/guidelines";
import { validRedirectUri, redirectMatches, parseScopes } from "../src/worker/mcp/oauth";

let failed = 0;
const check = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`); if (!ok) failed++; };
const throwsWith = (fn: () => unknown, re: RegExp) => { try { fn(); return false; } catch (e) { return e instanceof PatchError && re.test(e.message); } };

for (const preset of DESIGN_PRESETS) {
  const t = normalizeTokens(preset.tokens);
  const errs: string[] = [];
  for (const [id, ex] of [...Object.entries(LAYOUT_EXAMPLES), ...Object.entries(FREEFORM_EXAMPLES).map(([k, v]) => [`freeform:${k}`, v] as const)]) {
    try { buildValidSlide({ id: "x", ...ex }, id, t); } catch (e) { errs.push((e as Error).message.slice(0, 160)); }
  }
  check(`all layout + freeform examples valid on "${preset.name}"`, errs.length === 0, errs.join(" | "));
}
check("every layout id has an example", LAYOUT_IDS.every((id) => id in LAYOUT_EXAMPLES));

const showcase = JSON.parse(fs.readFileSync(new URL("./showcase-deck.json", import.meta.url), "utf8"));
for (const preset of DESIGN_PRESETS) {
  const t = normalizeTokens(preset.tokens);
  const errs: string[] = [];
  for (const s of showcase.slides) { try { buildValidSlide(s, s.id, t); } catch (e) { errs.push((e as Error).message.slice(0, 200)); } }
  check(`showcase deck valid on "${preset.name}"`, errs.length === 0, errs.join(" | "));
}

const t0 = normalizeTokens(DESIGN_PRESETS[0].tokens);
const base = { id: "a", layout: "freeform" };
const h = (extra: object) => ({ type: "heading", text: "Hi", col: 1, row: 1, w: 6, h: 1, ...extra });
const bv = (blocks: unknown[], n: string[] = [], extra: object = {}) => buildValidSlide({ ...base, ...extra, blocks }, "s", t0, n);
check("rejects unknown block type with allowed list", throwsWith(() => bv([h({ type: "carousel" })]), /Allowed: heading, text/));
check("missing placement is filled in automatically", (() => { const n: string[] = []; const s = bv([{ type: "heading", text: "x" }, { type: "text", text: "y" }], n); const [a, c] = s.blocks!; return a.col === 1 && !!a.w && !!a.h && c.row! > a.row! + a.h! - 1 && n.some((x) => /placed automatically/.test(x)); })());
check("block with no required field is dropped (note), other blocks stay", (() => { const n: string[] = []; const s = bv([{ type: "stat", label: "x", col: 1, row: 1, w: 3, h: 2 }, h({ row: 3 })], n); return s.blocks!.length === 1 && n.some((x) => /without "value"/.test(x)); })());
check("invalid enum (tone) is ignored with a note", (() => { const n: string[] = []; const s = bv([h({ tone: "neon" })], n); return s.blocks![0].tone === undefined && n.some((x) => /tone "neon"/.test(x)); })());
check("blocks on a fixed layout switch the slide to freeform (repair note)", (() => { const n: string[] = []; const s = buildValidSlide({ id: "a", layout: "content", title: "x", blocks: [h({})] }, "s", t0, n); return s.layout === "freeform" && n.some((x) => /freeform/.test(x)); })());
check("nested card is flattened into its parent", (() => { const s = bv([{ type: "card", col: 1, row: 1, w: 4, h: 3, blocks: [{ type: "card", blocks: [{ type: "text", text: "inner" }] }] }]); return s.blocks![0].blocks!.length === 1 && s.blocks![0].blocks![0].type === "text"; })());
check("unknown/html extra field is stripped, never rendered", (() => { const s = bv([h({ html: "<b>x</b>" })]); return !("html" in s.blocks![0]); })());
check("unknown layout name maps to the closest layout", (() => { const n: string[] = []; const s = buildValidSlide({ id: "a", layout: "three_pillars", title: "x" }, "s", t0, n); return s.layout === "two_column" && n.some((x) => /three_pillars/.test(x)); })() && buildValidSlide({ id: "a", layout: "carousel", title: "x" }, "s", t0).layout === "content");
check("freeform slide without blocks becomes a content slide", buildValidSlide({ id: "a", layout: "freeform", title: "Hello" }, "s", t0).layout === "content");
check("image background without image is ignored", buildValidSlide({ id: "a", layout: "title", background: "image" }, "s", t0).background === undefined);
check("variant a layout does not have is ignored", buildValidSlide({ id: "a", layout: "timeline", variant: "spiral", bullets: [{ text: "a" }] }, "s", t0).variant === undefined);
check("over-long strings and lists are truncated, not rejected", (() => { const n: string[] = []; const s = buildValidSlide({ id: "a", layout: "content", title: "t".repeat(400), body: "word ".repeat(400), bullets: Array.from({ length: 12 }, (_, i) => ({ text: "b" + i })) }, "s", t0, n); return s.title!.length <= 200 && s.body!.length <= 900 && s.bullets!.length === 8 && n.length >= 3; })());

// --- geometry: overlaps and overflow are repaired ---------------------------------------------
{
  const n: string[] = [];
  const s = bv([
    { type: "heading", text: "Build engineers who own outcomes", size: "3xl", col: 1, row: 2, w: 9, h: 2 },
    { type: "steps", items: [1, 2, 3, 4].map((i) => ({ text: `Step ${i}`, detail: "short detail" })), col: 8, row: 2, w: 5, h: 6 },
  ], n);
  const [a, c] = s.blocks!;
  check("overlap: heading (cols 1-9) vs steps (cols 8-12) is resolved without rejecting", a.col! + a.w! - 1 < c.col! && n.some((x) => /overlap resolved/.test(x)), JSON.stringify([a, c].map((b) => [b.col, b.w])));
  const s2 = bv([h({ w: 6, h: 2 }), { type: "text", text: "same spot", col: 1, row: 1, w: 6, h: 2 }]);
  const [x, y] = s2.blocks!;
  check("overlap: identical areas are separated (moved/stacked)", !(x.col! <= y.col! + y.w! - 1 && y.col! <= x.col! + x.w! - 1 && x.row! <= y.row! + y.h! - 1 && y.row! <= x.row! + x.h! - 1));
  const s3 = bv([{ type: "card", tone: "accent", col: 1, row: 1, w: 8, h: 4, blocks: [{ type: "text", text: "inside" }] }, { type: "shape", shape: "blob", col: 5, row: 1, w: 6, h: 6, layer: "back" }, { type: "image", asset: "x", col: 6, row: 2, w: 4, h: 3 }]);
  check("overlap: cards, shapes and images may still be layered", s3.blocks!.length === 3 && s3.blocks![0].col === 1 && s3.blocks![0].w === 8);
}
{
  const long = "Security assessments, penetration testing and managed monitoring for the mid-size Indonesian companies we already serve and trust us.";
  const n: string[] = [];
  const cards = [0, 1, 2].map((i) => ({ type: "card", col: 1 + i * 4, row: 3, w: 4, h: 2, blocks: [{ type: "heading", text: ["Cybersecurity", "Geospatial · GEO", "Emdash"][i], size: "l" }, { type: "text", text: long, size: "m" }] }));
  const s = bv([{ type: "heading", text: "Explore growth beyond core services", size: "3xl", col: 1, row: 1, w: 12, h: 2 }, ...cards], n);
  const g = gridMetrics(t0);
  const fits = s.blocks!.slice(1).every((b) => estimateHeight(b, b.w! * g.colW + (b.w! - 1) * g.gap, t0) <= (b.h! * g.rowH + (b.h! - 1) * g.gap) * 1.05);
  check("fit: three 4x2 cards with long text are made to fit (size/grow/shorten)", fits && s.blocks!.slice(1).every((b) => b.h! >= 2), n.filter((x) => /fit/.test(x)).join(" | "));
  check("fit: text keeps its words when steps down or growing are enough", s.blocks![1].blocks![1].text === long || n.some((x) => /size|grown/.test(x)));
}
{
  const n: string[] = [];
  const s = bv([h({ text: "A very long headline that certainly cannot fit into one narrow cell at this size", size: "4xl", w: 4 })], n);
  check("fit: impossible headline is shrunk/shortened with a note, not rejected", s.blocks!.length === 1 && n.some((x) => /adjusted to fit/.test(x)));
  const s2 = bv([h({ text: "x ".repeat(300), size: "3xl", w: 2, h: 1 })], n);
  { const b = s2.blocks![0]; const g = gridMetrics(t0); check("fit: hopeless text grows into free space and steps down instead of overflowing", b.h! > 1 && b.size !== "3xl" && estimateHeight(b, b.w! * g.colW + (b.w! - 1) * g.gap, t0) <= (b.h! * g.rowH + (b.h! - 1) * g.gap) * 1.05); }
}

// --- lenient patch: one bad slide never fails the whole change --------------------------------
{
  const mkDoc = (ids: string[]) => ({ schema_version: 2 as const, title: "d", slides: ids.map((id) => ({ id, layout: "content", title: "Old " + id, bullets: [{ text: "a" }] })) });
  const d0 = DocumentSchema.parse(mkDoc(["a", "b", "c"]));
  const ops = [
    { op: "replace_slide", id: "a", slide: { id: "a", layout: "section", title: "New A" } },
    { op: "replace_slide", id: "b", slide: { id: "b", layout: "freeform", title: "New B", subtitle: "kept words", blocks: [{ type: "gallery" }] } },
    { op: "replace_slide", id: "zzz", slide: { id: "zzz", layout: "section", title: "Nope" } },
    { op: "set_title", title: "Renamed" },
  ] as any[];
  check("strict applyPatch still throws on the first bad op", throwsWith(() => applyPatch(d0, t0, ops), /./));
  const res = applyPatch(d0, t0, ops, { lenient: true });
  check("lenient: valid ops apply, bad ops are reported", res.document.slides[0].title === "New A" && res.document.title === "Renamed" && res.failures.length === 2 && res.applied.length === 2, JSON.stringify(res.failures.map((f) => f.target)));
  const fb = applyFallbacks(res.document, t0, res.failures);
  const sb = fb.document.slides.find((s) => s.id === "b")!;
  check("fallback: failing replace keeps its words in a simpler fixed layout", sb.layout !== "freeform" && sb.title === "New B" && fb.fallbacks.some((f) => f.how === "simplified"), JSON.stringify(sb));
  check("fallback: replace of an unknown slide id is skipped, not fatal", fb.fallbacks.some((f) => f.target === "zzz" && f.how !== "simplified"));
  const pm = parseModelResponse({ reply: "x", ops: [{ op: "replace_slide", id: "a", slide: { id: "a", layout: "section", title: "ok" } }, { op: "teleport" }, { op: "remove_slide" }] });
  check("parseModelResponse: unreadable ops are rejected one by one, the rest survive", pm.response.ops.length === 1 && pm.rejected.length === 2);
}
check("composeReply: technical model replies never reach the user", (() => {
  const ops = Array.from({ length: 8 }, (_, i) => ({ op: "replace_slide", id: "s" + i, slide: { id: "s" + i, layout: "section" } })) as any[];
  return composeReply({ modelReply: "Corrected unsupported layout to `two_column`.", applied: ops, slideCount: 8, retries: 1, fallbacks: [] }) === "Redesigned 8 slides.";
})());
check("composeReply: clean short replies are kept; op names become sentences", composeReply({ modelReply: "Made the hero bolder.", applied: [{ op: "update_slide", id: "a", set: {} }], slideCount: 8, retries: 0, fallbacks: [] }) === "Made the hero bolder." && composeReply({ modelReply: "Done: set_tokens.", applied: [{ op: "set_tokens", set: {} }], slideCount: 8, retries: 0, fallbacks: [] }) === "Updated the colors, fonts or spacing.");
check("composeReply: fallbacks are mentioned in plain words", /simpler layout/.test(composeReply({ modelReply: "", applied: [{ op: "set_title", title: "x" }], slideCount: 3, retries: 2, fallbacks: [{ target: "a", how: "simplified", message: "m" }] })));
check("whole-deck intent: Indonesian/English regenerate phrases", wantsRedesignAll("coba regenerate ulang semuanya, aku kurang suka dengan tampilannya") && wantsRedesignAll("Redesign the whole deck") && wantsRedesignAll("restyle all slides") && !wantsRedesignAll("Make slide 3 bolder") && !wantsRedesignAll("regenerate slide 2") && wantsRedesignAll("regeneratte ulang") && wantsRedesignAll("regenerate ualng") && !wantsRedesignAll("regenerate this slide") && !wantsRedesignAll("refresh the numbers") );

const notes: string[] = [];
const fixed = buildValidSlide({ id: "a", layout: "Bento", blocks: [h({ type: "title", text: "Hi", w: 20, size: "huge", tone: "Accent", col: 8 })] }, "s", t0, notes);
check("repair: alias layout/type/size/tone and clamp placement", fixed.layout === "freeform" && fixed.blocks![0].type === "heading" && fixed.blocks![0].tone === "accent" && fixed.blocks![0].col! + fixed.blocks![0].w! - 1 <= 12, notes.join("; "));
const mid = buildValidSlide({ ...base, blocks: [h({ text: "A fairly long headline that needs more than one line here", size: "4xl", w: 6, h: 2 })] }, "s", t0, []);
check("fit: oversized heading grows into free space or is shrunk to fit", mid.blocks![0].size !== "4xl" || mid.blocks![0].h! > 2);

const resp = parseModelResponse({ reply: "ok", ops: [{ op: "add_slide", after: null, slide: { layout: "bento", blocks: [h({})] } }, { op: "update_slide", id: "a", set: { variant: null, layout: "columns" } }] });
check("parseModelResponse repairs slides before strict parse", (resp.response.ops[0] as any).slide.layout === "freeform" && (resp.response.ops[1] as any).set.layout === "two_column" && (resp.response.ops[1] as any).set.variant === null);

const v1 = { schema_version: 1, title: "Old", slides: [{ id: "s1", layout: "title", title: "Hello" }] };
const m = migrateDocument(v1);
check("v1 document migrates to v2 unchanged", m.schema_version === 2 && m.slides[0].title === "Hello");
check("v2 schema parses a v1-shaped slide", DocumentSchema.safeParse({ ...v1, schema_version: 2 }).success);
check("future schema versions are rejected", (() => { try { migrateDocument({ schema_version: 9, title: "x", slides: [] }); return false; } catch { return true; } })());

const doc = emptyDocument("t");
const r = applyPatch(doc, t0, [{ op: "add_slide", after: null, slide: { id: "f", layout: "freeform", blocks: [h({})] } as any }]);
check("applyPatch adds a freeform slide", r.document.slides[0].layout === "freeform");

import { demoDocument } from "../src/shared/demo";
for (const preset of DESIGN_PRESETS) {
  const tt = normalizeTokens(preset.tokens), errs: string[] = [];
  for (const s of demoDocument().slides) { try { buildValidSlide(s, s.id, tt); } catch (e) { errs.push((e as Error).message.slice(0, 200)); } }
  check(`demo deck valid on "${preset.name}"`, errs.length === 0, errs.join(" | "));
}
// ---- composition, balance, infographics, auto icons -------------------------------------------------------------
import { arrangeBlocks, balanceBlocks } from "../src/shared/compose";
import { withAutoIcons, iconFor } from "../src/shared/autoicon";
import { renderDeck } from "../src/shared/render";
import { GRID_COLS, GRID_ROWS } from "../src/shared/freeform";
const inGrid = (bs: any[]) => bs.every((b) => b.col >= 1 && b.row >= 1 && b.col + b.w - 1 <= GRID_COLS && b.row + b.h - 1 <= GRID_ROWS);
const textOverlap = (bs: any[]) => bs.some((a, i) => bs.some((c, j) => j > i && !["shape", "divider", "spacer", "card", "image"].includes(a.type) && !["shape", "divider", "spacer", "card", "image"].includes(c.type) && a.col <= c.col + c.w - 1 && c.col <= a.col + a.w - 1 && a.row <= c.row + c.h - 1 && c.row <= a.row + a.h - 1));
for (const k of ["arranged_split", "arranged_cards", "arranged_bento", "visual_meters", "visual_before_after"]) {
  const n: string[] = [];
  const s = buildValidSlide({ id: "a", ...(FREEFORM_EXAMPLES as any)[k] }, k, t0, n);
  check(`arranged example "${k}" is placed on the grid without overlaps`, s.layout === "freeform" && inGrid(s.blocks as any[]) && !textOverlap(s.blocks as any[]) && n.some((x) => /arranged as/.test(x)), JSON.stringify((s.blocks ?? []).map((b: any) => [b.type, b.col, b.row, b.w, b.h])));
}
check("arranged cards are equal width and share a row", (() => {
  const s = buildValidSlide({ id: "a", ...(FREEFORM_EXAMPLES as any).arranged_cards }, "c", t0);
  const cs = (s.blocks as any[]).filter((b) => b.type === "card");
  return cs.length === 3 && cs.every((b) => b.w === cs[0].w && b.h === cs[0].h && b.row === cs[0].row) && cs[0].col === 1 && cs[2].col + cs[2].w - 1 === GRID_COLS;
})());
check("arranged content is vertically centred (balanced top and bottom margins)", (() => {
  const s = buildValidSlide({ id: "a", ...(FREEFORM_EXAMPLES as any).arranged_cards }, "c", t0);
  const bs = (s.blocks as any[]).filter((b) => b.type !== "shape");
  const top = Math.min(...bs.map((b) => b.row)) - 1, bottom = GRID_ROWS - Math.max(...bs.map((b) => b.row + b.h - 1));
  return Math.abs(top - bottom) <= 1;
})());
check("meter/diagram aliases map to the block types with their variant", (() => {
  const s = buildValidSlide({ id: "a", layout: "freeform", blocks: [{ type: "funnel", items: [{ text: "a" }, { text: "b" }, { text: "c" }], col: 1, row: 1, w: 6, h: 4 }, { type: "gauge", value: "50%", col: 7, row: 1, w: 4, h: 4 }] }, "s", t0);
  const b = s.blocks as any[];
  return b[0].type === "diagram" && b[0].variant === "funnel" && b[1].type === "meter" && b[1].variant === "gauge";
})());
check("balance: stacked sibling cards get the same size and type scale", (() => {
  const card = (row: number, h: number, w: number, hs: string, ts: string) => ({ type: "card", col: 8, row, w, h, blocks: [{ type: "heading", text: "x", size: hs }, { type: "text", text: "y", variant: "caption", size: ts }] });
  const out: any[] = balanceBlocks([{ type: "heading", text: "t", col: 1, row: 2, w: 7, h: 2 } as any, card(2, 3, 5, "m", "xs") as any, card(5, 4, 4, "l", "s") as any]);
  const cs = out.filter((b) => b.type === "card");
  return cs[0].w === cs[1].w && cs[0].h === cs[1].h && cs[0].blocks[0].size === "l" && cs[1].blocks[1].size === "s" && cs[0].blocks[1].size === "s";
})());
check("balance is idempotent and keeps blocks on the grid", (() => {
  const blocks: any[] = [{ type: "heading", text: "t", col: 1, row: 1, w: 12, h: 1 }, { type: "card", col: 1, row: 4, w: 4, h: 4, blocks: [{ type: "heading", text: "a" }] }, { type: "card", col: 5, row: 4, w: 4, h: 4, blocks: [{ type: "heading", text: "b" }] }, { type: "card", col: 9, row: 4, w: 4, h: 4, blocks: [{ type: "heading", text: "c" }] }];
  const once = balanceBlocks(blocks), twice = balanceBlocks(once);
  return JSON.stringify(once) === JSON.stringify(twice) && inGrid(once);
})());
check("auto icons: keyword match attaches a registry icon, no match leaves it alone", iconFor("Cybersecurity services") === "shield-check" && iconFor("Geospatial mapping") === "map-pin" && iconFor("Rising labor costs") === "coins" && iconFor("Qwerty zzz") === undefined);
check("auto icons: cards, bullets and list items without icons get them; stored doc is not mutated", (() => {
  const doc: any = { ...emptyDocument(), slides: [
    { id: "a", layout: "content", title: "x", bullets: [{ text: "Protect margin and cost" }, { text: "Bring new business ideas" }] },
    { id: "b", layout: "freeform", blocks: [{ type: "card", col: 1, row: 2, w: 4, h: 4, blocks: [{ type: "heading", text: "Cybersecurity" }, { type: "text", text: "Assessments" }] }, { type: "list", col: 6, row: 2, w: 6, h: 4, items: [{ text: "Learn AI tools" }, { text: "Zzz" }] }] },
  ] };
  const before = JSON.stringify(doc);
  const out: any = withAutoIcons(doc);
  return JSON.stringify(doc) === before && out.slides[0].bullets.every((x: any) => x.icon) && out.slides[1].blocks[0].blocks[0].type === "icon" && out.slides[1].blocks[1].items[0].icon && !out.slides[1].blocks[1].items[1].icon;
})());
check("infographics: every diagram/meter variant renders SVG/HTML without NaN or undefined", (() => {
  const items = [{ text: "One", detail: "first", icon: "rocket" }, { text: "Two", detail: "second" }, { text: "Three", detail: "third" }, { text: "Four" }];
  const blocks: any[] = [
    ...["ring", "gauge", "bar", "pictogram"].map((variant) => ({ type: "meter", variant, value: variant === "pictogram" ? "7/10" : "72%", label: "L", detail: "D", icon: "user" })),
    { type: "meter", variant: "bars", items: items.map((it, i) => ({ text: it.text, detail: `${60 - i * 10}%` })) },
    ...["flow", "beforeafter", "funnel", "pyramid", "cycle", "hub", "pressure", "venn", "matrix"].map((variant) => ({ type: "diagram", variant, label: "Centre", detail: "y", items: variant === "beforeafter" ? items.slice(0, 2) : variant === "venn" ? items.slice(0, 3) : items })),
  ].map((b, i) => ({ ...b, col: 1 + (i % 3) * 4, row: 1 + Math.floor(i / 3) * 2, w: 4, h: 2 }));
  const html = renderDeck({ ...emptyDocument(), slides: [{ id: "a", layout: "freeform", blocks }] } as any, t0, { icons: {}, animations: {} } as any, { mode: "preview" } as any);
  return html.includes("mt-ring") && html.includes("mt-gauge") && html.includes("mt-picto") && html.includes("dg-venn") && html.includes("dg-mx") && html.includes("dg-rad") && !/NaN|undefined|Infinity/.test(html.slice(html.indexOf('class="ff"')));
})());
check("real-deck-shaped fixture (synthetic) renders and arranged visual redesign stays valid", (() => {
  const fx = JSON.parse(fs.readFileSync(new URL("./fixtures/company-direction-2027.json", import.meta.url), "utf8"));
  return fx.slides.length === 8 && fx.slides.every((s: any) => { try { buildValidSlide(s, s.id, t0); return true; } catch { return false; } });
})());

const prefix = buildSystemPrefix({ packs: [], icons: ["rocket"], animations: [] });
check("prefix is deterministic (byte-identical)", prefix === buildSystemPrefix({ packs: [], icons: ["rocket"], animations: [] }));
check("prefix lists every layout and block type", LAYOUT_IDS.every((id) => prefix.includes(`- ${id}:`)) && ["heading", "steps", "shape", "card"].every((b) => prefix.includes(`- ${b} `) || prefix.includes(`- ${b}{`)));
console.log(`prefix ~${Math.ceil(prefix.length / 3.6)} tokens (${prefix.length} chars)`);

// ---- PT-6: ingest extraction, slugs, share meta, content CSP ----
check("normalizeColor: hex/rgb/hsl, drops transparent", normalizeColor("#ABC") === "#aabbcc" && normalizeColor("rgb(255, 90, 54)") === "#ff5a36" && normalizeColor("hsl(0 100% 50%)") === "#ff0000" && normalizeColor("rgba(0,0,0,.2)") === null && normalizeColor("#00000020") === null);
check("toPx: px/rem/clamp", toPx("24px") === 24 && toPx("1.5rem") === 24 && toPx("clamp(2rem, 5vw, 80px)") === 96);
const deckHtml = `<html><head><link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@700&amp;family=DM+Sans&display=swap"><style>
:root{--bg:#0b1020;--ink:#eef;--accent:#ff5a36;--r:14px}
body{background:var(--bg);color:var(--ink);font-family:'DM Sans',sans-serif;font-size:20px}
h1{font-family:'Playfair Display',serif;font-size:72px;letter-spacing:-0.03em;font-weight:700;text-transform:uppercase}
.card{background:#151b33;border-radius:var(--r);padding:24px;box-shadow:0 10px 30px rgba(0,0,0,.3)}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:24px}.kpi{color:var(--accent);font-size:64px}.muted{color:#8890aa}
@media (max-width:800px){.grid{grid-template-columns:1fr}}</style></head>
<body><section class="slide hero"><h1>Confidential revenue plan</h1><div class="grid"><div class="card kpi">42</div></div></section><script src="https://cdn.jsdelivr.net/npm/reveal.js/dist/reveal.js"></script></body></html>`;
const x = extractDesign(deckHtml);
check("extract: CSS vars resolved into colors by role", x.colors.background[0]?.value === "#0b1020" && x.colors.text.some((c) => c.value === "#ff5a36") && x.cssVars.some((v) => v.name === "--accent"));
check("extract: fonts (heading vs body, Google Fonts)", x.fonts.headingFamily === "Playfair Display" && x.fonts.bodyFamily === "DM Sans" && x.fonts.googleFonts.includes("DM Sans"));
check("extract: type scale, radius, spacing, layout, libraries", x.typeScale[0].px === 72 && x.radius[0].value === 14 && x.spacing.some((s) => s.value === 24) && x.layout.grid >= 1 && x.layout.mediaQueries === 1 && x.structure.libraries.includes("reveal.js") && x.uppercaseHeadings);
check("extract: never contains deck text", !JSON.stringify(x).includes("Confidential") && !JSON.stringify(x).includes("revenue plan"));
const prop = heuristicProposal(x, "board-deck.html");
check("heuristic proposal is valid Vellum tokens", DesignTokensSchema.safeParse(prop.tokens).success && prop.tokens.colors.background === "#0b1020" && prop.tokens.colors.accent === "#ff5a36" && prop.tokens.typography.headingFont === "Playfair Display" && prop.tokens.typography.headingCase === "uppercase" && prop.tokens.layout.radius === 14);
check("closestFont maps unknown fonts to installed ones", closestFont("Helvetica Neue", "heading") === "Space Grotesk" && closestFont("EB Garamond", "heading") === "Instrument Serif" && closestFont("Fira Code", "body") === "JetBrains Mono");
check("proposal from empty CSS still valid", DesignTokensSchema.safeParse(heuristicProposal(extractDesign("<html><body><p>hi</p></body></html>")).tokens).success);
const ins = heuristicInsight(x);
check("heuristic insight: score + components, no text", ins.qualityScore > 50 && ins.components.includes("card") && ins.components.includes("kpi") && !JSON.stringify(ins).includes("Confidential"));
check("htmlToOutline: per-section text for conversion, scripts dropped", /--- Slide 1 ---[\s\S]*Confidential revenue plan/.test(htmlToOutline(deckHtml)) && !htmlToOutline(deckHtml).includes("reveal.js"));
const sid = newShortId();
check("short id: 10 chars, unambiguous alphabet, random", /^[a-km-np-z2-9]{10}$/.test(sid) && sid !== newShortId());
check("slug = name + short id", makeSlug("Q3 Board Update — Final!", "abcdefghij") === "q3-board-update-final-abcdefghij" && slugBase("   ") === "deck" && slugBase("Ünïcode Déck") === "unicode-deck");
const shareBase = { id: "00000000-0000-0000-0000-000000000000", title: "Quarterly *Review*", description: "Plans & numbers", status: "public", document: emptyDocument("x") } as any;
const pub = shareMeta(shareBase, "https://v.example/p/q-abc", false);
check("share meta: og + twitter + noindex, escaped", pub.tags.includes('<meta property="og:title" content="Quarterly Review">') && pub.tags.includes('content="Plans &amp; numbers"') && pub.tags.includes('name="twitter:card" content="summary"') && pub.tags.includes('name="robots" content="noindex'));
const locked = shareMeta({ ...shareBase, status: "password" }, "https://v.example/p/q-abc", true);
check("share meta: password decks show title + Protected only", locked.tags.includes('og:description" content="Protected"') && !locked.tags.includes("Plans") && !locked.tags.includes('name="description"'));
const csp = contentCsp("https://vellum.example");
check("content CSP: sandbox without same-origin, framed only by the app, no forms/plugins", /sandbox allow-scripts/.test(csp) && !/allow-same-origin/.test(csp) && /frame-ancestors https:\/\/vellum\.example/.test(csp) && /form-action 'none'/.test(csp) && /object-src 'none'/.test(csp));

// Pyramid: numbers use their own class (".pn" is the page-number class) and labels share the layer bands.
const pyrDoc = migrateDocument({ ...emptyDocument("p"), slides: [{ id: "s1", layout: "freeform", blocks: [{ type: "diagram", variant: "pyramid", items: [{ text: "Vision" }, { text: "Strategy" }, { text: "Execution" }], col: 1, row: 1, w: 12, h: 6 }] }] });
const pyrHtml = renderDeck(pyrDoc, normalizeTokens(DESIGN_PRESETS[1].tokens), { icons: {}, animations: {} } as any, { mode: "publish" } as any);
check("pyramid numbers don't reuse the page-number class", /class="pyn"/.test(pyrHtml) && !/<span class="pn" style="top:/.test(pyrHtml));
const bands = [...pyrHtml.matchAll(/class="lb" style="height:([\d.]+)px"/g)].map((m) => Number(m[1]));
const triH = Number(pyrHtml.match(/class="tri" style="width:[\d.]+px;height:([\d.]+)px"/)?.[1]);
check("pyramid label rows add up to the triangle height", bands.length === 3 && Math.abs(bands.reduce((a, b) => a + b, 0) - triH) < 1);

// ---- PT-7 design tokens / theme ----
const tokJson = JSON.parse(fs.readFileSync("src/client/theme/tokens.json", "utf8"));
const kitJson = fs.existsSync("/workspace/vellum-notes/design-kit/Vellum-Kit/tokens/tokens.json") ? JSON.parse(fs.readFileSync("/workspace/vellum-notes/design-kit/Vellum-Kit/tokens/tokens.json", "utf8")) : tokJson;
const tokCss = fs.readFileSync("src/client/theme/tokens.css", "utf8");
const cssBlock = (sel: RegExp) => Object.fromEntries([...(tokCss.match(sel)?.[1] ?? "").matchAll(/--([a-z-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim().toUpperCase()]));
const cssDark = cssBlock(/:root, \[data-theme="dark"\] \{([^}]+)\}/), cssLight = cssBlock(/\[data-theme="light"\] \{([^}]+)\}/);
const mism: string[] = [];
for (const [mode, css] of [["dark", cssDark], ["light", cssLight]] as const) for (const [k, v] of Object.entries(tokJson[mode] as Record<string, string>)) if (css[k] !== v.toUpperCase()) mism.push(`${mode}.${k}`);
check("tokens.css mirrors tokens.json for dark + light", mism.length === 0 && Object.keys(cssDark).length >= 15, mism.join(","));
check("app tokens.json is the kit's tokens.json", JSON.stringify(tokJson) === JSON.stringify(kitJson));
const appCss = fs.readFileSync("src/client/styles.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const strayHex = [...appCss.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0].toUpperCase()).filter((h) => !["#09090B", "#EDEDEF", "#A1A1AA", "#F5C518", "#000", "#FFF", "#111", "#8884", "#0003"].includes(h));
check("styles.css uses semantic tokens (no stray brand hex; old champagne #F2C14E gone)", strayHex.length === 0 && !/f2c14e|fraunces,georgia/i.test(appCss), strayHex.join(","));
const lum = (hex: string) => { const n = hex.replace("#", ""); const [r, g, b] = [0, 2, 4].map((i) => { const c = parseInt(n.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const low: string[] = [];
for (const mode of ["dark", "light"] as const) {
  const t = tokJson[mode];
  for (const bgk of ["bg", "surface", "elevated"]) {
    for (const fg of ["text", "muted", "accent", "success", "danger", "warning", "info"]) if (ratio(t[fg], t[bgk]) < 4.5) low.push(`${mode} ${fg}/${bgk} ${ratio(t[fg], t[bgk]).toFixed(2)}`);
    for (const ui of ["control", "focus"]) if (ratio(t[ui], t[bgk]) < 3) low.push(`${mode} ${ui}/${bgk} ${ratio(t[ui], t[bgk]).toFixed(2)}`);
  }
  if (ratio(t.onprimary, t.primary) < 4.5) low.push(`${mode} onprimary/primary`);
}
check("WCAG AA token pairs: text/muted/accent/status ≥4.5:1, control/focus ≥3:1 on bg/surface/elevated", low.length === 0, low.join(" | "));
check("light primary button gets an accent edge (gold on white is < 3:1)", ratio(tokJson.light.primary, tokJson.light.surface) < 3 && /\[data-theme="light"\]\{[^}]*--primary-edge:var\(--accent\)/.test(appCss));
check("theme: System follows the OS, explicit choices don't", resolveTheme("system", true) === "dark" && resolveTheme("system", false) === "light" && resolveTheme("light", true) === "light" && resolveTheme("dark", false) === "dark");
check("theme: bad or blocked storage falls back to System", readPref({ getItem: () => "neon" }) === "system" && readPref({ getItem: () => { throw new Error("blocked"); } }) === "system" && readPref(null) === "system" && readPref({ getItem: () => "light" }) === "light");
const indexHtml = fs.readFileSync("index.html", "utf8");
check("theme applied before first paint (inline script in <head>, before the app bundle)", indexHtml.indexOf("vellum-theme") > 0 && indexHtml.indexOf("vellum-theme") < indexHtml.indexOf("/src/client/main.tsx") && indexHtml.indexOf("vellum-theme") < indexHtml.indexOf("</head>"));
const themeDeckHtml = renderDeck(migrateDocument({ ...emptyDocument("t"), slides: [{ id: "s1", layout: "title", title: "Hi" }] } as any), normalizeTokens(DESIGN_PRESETS[0].tokens), { icons: {}, animations: {} } as any, { mode: "publish" } as any);
check("generated decks use their own design-system tokens, never the app theme", !/data-theme|--onprimary|vellum-theme|Geist|#141416|#1C1C1F/i.test(themeDeckHtml) && /--surface:#1b1916/.test(themeDeckHtml));

// ---- PT-7 follow-up: scope widening, export helpers, per-user theme values ----
{
  const doc = migrateDocument({ ...emptyDocument("t"), slides: [1, 2, 3, 4].map((n) => ({ id: `s${n}`, layout: "title", title: `T${n}` })) } as any);
  const ids = (active: string[], text: string) => focusSlides(doc, active, text).map((x) => x.id).join(",");
  check("focus: 'Slide N only' selection with no widening words stays on that slide", ids(["s2"], "make the title bigger") === "s2");
  check("focus: 'semua slide' widens past the selector", ids(["s2"], "tolong ubah semua slide jadi lebih terang") === "s1,s2,s3,s4");
  check("focus: 'semuanya', 'seluruh deck', 'every slide', 'whole deck' all widen", ["regenerate ulang semuanya", "ubah seluruh deck", "restyle every slide", "use a darker palette across the whole deck"].every((t) => ids(["s2"], t) === "s1,s2,s3,s4"));
  check("focus: named slide numbers are added to the selection", ids(["s2"], "also fix slide 4") === "s2,s4");
  check("wantsRedesignAll: 'regenerate semua slide' with a slide selected in the UI", wantsRedesignAll("regenerate semua slide") && wantsWholeDeck("semua slide"));
  const bad = ["http://127.0.0.1/x.png", "https://localhost/x.png", "https://10.0.0.5/x.png", "https://192.168.1.2/x.png", "https://169.254.169.254/latest", "https://[::1]/x.png", "https://user:pw@example.com/x.png", "ftp://example.com/x.png", "https://intranet/x.png", "https://app.internal/x.png"];
  check("export: remote image inlining refuses private, internal, credentialed and non-https URLs", bad.every((u) => inlinableRemoteUrl(u) === null), bad.filter((u) => inlinableRemoteUrl(u) !== null).join(" "));
  check("export: public https image URLs are allowed", inlinableRemoteUrl("https://images.example.com/a.png")?.hostname === "images.example.com");
  check("export: data URIs are base64 of the bytes", toDataUri(new Uint8Array([104, 105]).buffer, "text/plain") === "data:text/plain;base64,aGk=");
  const png = new Uint8Array([137, 80, 78, 71]).buffer;
  const env = { ASSETS: { fetch: async (u: Request | string) => String(typeof u === "string" ? u : u.url).includes("/fonts/") ? new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "font/woff2" } }) : new Response("nope", { status: 404 }) }, BUCKET: { get: async () => null } } as any;
  const failFetch = async () => { throw new Error("offline"); };
  const out = await inlineDeckHtml(env, `<html><head><style>@font-face{font-family:X;src:url(/fonts/x.woff2) format("woff2")}</style></head><body><img src="https://images.example.com/a.png" alt=""><img src="http://127.0.0.1/secret.png"></body></html>`, "https://vellum.test", failFetch as any);
  check("export: app fonts become data URIs", out.includes("data:font/woff2;base64,AQID") && !out.includes("/fonts/x.woff2"));
  check("export: images that can't be fetched stay linked, private ones are never fetched", out.includes('src="https://images.example.com/a.png"') && out.includes("127.0.0.1/secret.png"));
  const pw = withPrintScript("<html><body><p>x</p></body></html>");
  check("export: print view auto-prints after fonts are ready, inside one script", /fonts\.ready/.test(pw) && /print\(\)/.test(pw) && pw.endsWith("</body></html>") && /script-src 'unsafe-inline'/.test(PRINT_CSP) && /connect-src 'none'/.test(PRINT_CSP));
  void png;
}
// ---------- PT-8: MCP design-system schema, validation, OAuth helpers ----------
{
  const { tokens, notes } = applyTokensPatch(DESIGN_PRESETS[1].tokens, { colors: { accent: "#123456" }, typography: { headingFont: "Helvetica Neue" } });
  check("mcp: patch merges onto the preset, other tokens kept", tokens.colors.accent === "#123456" && tokens.colors.background === DESIGN_PRESETS[1].tokens.colors.background);
  check("mcp: unknown font mapped + noted", tokens.typography.headingFont !== "Helvetica Neue" && notes.length === 1 && DesignTokensSchema.safeParse(tokens).success);
  check("mcp: patch schema strict (unknown key, logo URL)", !TokensPatchSchema.safeParse({ colors: { foo: "#fff" } }).success && !TokensPatchSchema.safeParse({ logo: { lightUrl: "https://x" } }).success);
  check("mcp: chart palette bounds", !TokensPatchSchema.safeParse({ colors: { chart: ["#fff"] } }).success && TokensPatchSchema.safeParse({ colors: { chart: ["#fff", "#000", "#f00"] } }).success);
  check("mcp: rules limits", !RulesPatchSchema.safeParse({ do: Array(13).fill("x") }).success && !RulesPatchSchema.safeParse({ components: [{ name: "x" }] }).success);
  const merged = applyRulesPatch({ do: ["a"], dont: ["b"] }, { do: [] });
  check("mcp: rules lists replace whole, others kept", Array.isArray(merged.do) && (merged.do as unknown[]).length === 0 && (merged.dont as string[])[0] === "b");
  check("mcp: contrast black/white = 21", Math.round(contrast("#000000", "#ffffff")) === 21);
  const errs = DESIGN_PRESETS.flatMap((p) => validateDesignSystem({ tokens: p.tokens, rules: {}, description: p.description }).issues.filter((i) => i.level === "error").map((i) => `${p.name}: ${i.message}`));
  check("mcp: all presets pass the contrast errors", errs.length === 0, errs.join(" | "));
  const bad = validateDesignSystem({ tokens: { ...DESIGN_PRESETS[0].tokens, colors: { ...DESIGN_PRESETS[0].tokens.colors, text: "#222222", background: "#111111" } } });
  check("mcp: low contrast is an error with a path", !bad.ok && bad.issues.some((i) => i.path === "colors.text" && i.level === "error"));
  check("mcp: every guideline topic renders", GUIDELINE_TOPICS.every((t) => guidelines(t).length > 100) && guidelines("all").length > 3000);
  check("mcp: redirect URIs", validRedirectUri("https://chatgpt.com/connector_platform_oauth_redirect") && validRedirectUri("http://127.0.0.1:1234/cb") && validRedirectUri("cursor.app://cb")
    && !validRedirectUri("http://example.com/cb") && !validRedirectUri("javascript:alert(1)") && !validRedirectUri("https://x.example/#f") && !validRedirectUri("data:text/html,x"));
  check("mcp: loopback port may differ, path may not", redirectMatches(["http://127.0.0.1/cb"], "http://127.0.0.1:5555/cb") && !redirectMatches(["http://127.0.0.1/cb"], "http://127.0.0.1:5555/other") && !redirectMatches(["https://a.example/cb"], "https://a.example/cb2"));
  check("mcp: scopes parse", parseScopes("")!.length === 2 && parseScopes("design_systems:read")!.join() === "design_systems:read" && parseScopes("admin") === null && parseScopes("openid offline_access")!.length === 2);
}

{
  check("chat: default limit is 50,000 characters", MAX_MESSAGE_CHARS === 50_000);
  check("chat: empty and over-limit errors name the actual limit", messageLengthError("") === "Message is empty." && messageLengthError("x".repeat(MAX_MESSAGE_CHARS + 1)) === messageTooLong(MAX_MESSAGE_CHARS + 1) && messageTooLong(9000).includes("9000") && messageTooLong(9000).includes("50000") && !messageLengthError("ok") && !messageLengthError("x".repeat(MAX_MESSAGE_CHARS)));
  const long = "Engineering Transformation 2027\n" + "A".repeat(10_000);
  const built = buildMessages({
    systemPrefix: "sys", doc: emptyDocument(), tokens: DESIGN_PRESETS[0].tokens, activeSlideIds: [],
    summary: "", recent: [], files: [], userText: long, softInputLimit: 200_000,
  });
  const requestOf = (built: { messages: { content: string | { type: string; text?: string }[] }[] }) => {
    const last = built.messages.at(-1)!;
    const text = typeof last.content === "string" ? last.content : last.content.find((p) => p.type === "text")?.text ?? "";
    return text.match(/<request>([\s\S]*)<\/request>/)?.[1] ?? "";
  };
  check("chat: a 10k-character outline is passed to the model in full (no hidden truncation)", requestOf(built) === long, `got ${requestOf(built).length}`);
  const cap = "B".repeat(MAX_MESSAGE_CHARS);
  const built2 = buildMessages({
    systemPrefix: "sys", doc: emptyDocument(), tokens: DESIGN_PRESETS[0].tokens, activeSlideIds: [],
    summary: "older summary", recent: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }], files: [], userText: cap, softInputLimit: 200_000,
  });
  check("chat: a message at the 50,000 limit is still passed in full; context shedding never cuts the request", requestOf(built2) === cap, `got ${requestOf(built2).length}`);
}

process.exit(failed ? 1 : 0);

