// Pure unit checks (no server, no DB): examples, showcase deck, repair, migration, validation messages.
//   npm run test:unit
import fs from "node:fs";
import { LAYOUT_EXAMPLES, FREEFORM_EXAMPLES } from "../src/shared/examples";
import { buildValidSlide, parseModelResponse, applyPatch, PatchError } from "../src/shared/patch";
import { DocumentSchema, LAYOUT_IDS, migrateDocument, emptyDocument } from "../src/shared/document";
import { DESIGN_PRESETS, normalizeTokens } from "../src/shared/tokens";
import { buildSystemPrefix } from "../src/worker/ai/prompt";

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
check("rejects unknown block type with allowed list", throwsWith(() => buildValidSlide({ ...base, blocks: [h({ type: "carousel" })] }, "s", t0), /Allowed: heading, text/));
check("rejects missing placement", throwsWith(() => buildValidSlide({ ...base, blocks: [{ type: "heading", text: "x" }] }, "s", t0), /need col, row, w and h/));
check("rejects block with no required field", throwsWith(() => buildValidSlide({ ...base, blocks: [{ type: "stat", label: "x", col: 1, row: 1, w: 3, h: 2 }] }, "s", t0), /require "value"/));
check("rejects bad enum (tone) listing values", throwsWith(() => buildValidSlide({ ...base, blocks: [h({ tone: "neon" })] }, "s", t0), /Allowed: default, muted, accent/));
check("blocks on a fixed layout switch the slide to freeform (repair note)", (() => { const n: string[] = []; const s = buildValidSlide({ id: "a", layout: "content", title: "x", blocks: [h({})] }, "s", t0, n); return s.layout === "freeform" && n.some((x) => /freeform/.test(x)); })());
check("rejects nested card inside a card", throwsWith(() => buildValidSlide({ ...base, blocks: [{ type: "card", col: 1, row: 1, w: 4, h: 3, blocks: [{ type: "card", blocks: [] }] }] }, "s", t0), /./));
check("rejects html-looking extra field", throwsWith(() => buildValidSlide({ ...base, blocks: [h({ html: "<b>x</b>" })] }, "s", t0), /unknown field|not used/));
check("rejects unknown layout with allowed list", throwsWith(() => buildValidSlide({ id: "a", layout: "carousel" }, "s", t0), /Allowed: title, section/));
check("rejects a freeform slide without blocks", throwsWith(() => buildValidSlide({ id: "a", layout: "freeform" }, "s", t0), /at least one block/));
check("rejects image background without image", throwsWith(() => buildValidSlide({ id: "a", layout: "title", background: "image" }, "s", t0), /backgroundImage/));

const notes: string[] = [];
const fixed = buildValidSlide({ id: "a", layout: "Bento", blocks: [h({ type: "title", text: "Hi", w: 20, size: "huge", tone: "Accent", col: 8 })] }, "s", t0, notes);
check("repair: alias layout/type/size/tone and clamp placement", fixed.layout === "freeform" && fixed.blocks![0].type === "heading" && fixed.blocks![0].tone === "accent" && fixed.blocks![0].col! + fixed.blocks![0].w! - 1 <= 12, notes.join("; "));
const mid = buildValidSlide({ ...base, blocks: [h({ text: "A fairly long headline that needs more than one line here", size: "4xl", w: 6, h: 2 })] }, "s", t0, []);
check("fit: oversized heading is shrunk to fit", mid.blocks![0].size !== "4xl");
check("fit: impossible headline is rejected, not left overflowing", throwsWith(() => buildValidSlide({ ...base, blocks: [h({ text: "A very long headline that certainly cannot fit into one narrow cell at this size", size: "4xl", w: 4 })] }, "s", t0), /cannot fit/));
check("fit: hopeless text is rejected with guidance", throwsWith(() => buildValidSlide({ ...base, blocks: [h({ text: "x ".repeat(300), size: "3xl", w: 2, h: 1 })] }, "s", t0), /cannot fit/));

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
const prefix = buildSystemPrefix({ packs: [], icons: ["rocket"], animations: [] });
check("prefix is deterministic (byte-identical)", prefix === buildSystemPrefix({ packs: [], icons: ["rocket"], animations: [] }));
check("prefix lists every layout and block type", LAYOUT_IDS.every((id) => prefix.includes(`- ${id}:`)) && ["heading", "steps", "shape", "card"].every((b) => prefix.includes(`- ${b} `) || prefix.includes(`- ${b}{`)));
console.log(`prefix ~${Math.ceil(prefix.length / 3.6)} tokens (${prefix.length} chars)`);
process.exit(failed ? 1 : 0);
