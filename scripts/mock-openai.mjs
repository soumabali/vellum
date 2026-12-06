// A tiny OpenAI-compatible mock for local development and end-to-end tests without a real key.
// Supports POST /v1/chat/completions and /v1/responses, function calling (read_file) and JSON patches.
// Run: npm run mock:openai   then in Settings use base URL http://127.0.0.1:8788/v1, model "mock-luna", token "sk-test-local".
// It logs per-request sizes and whether the system prefix was byte-identical to the previous call (cacheable).
import { readFileSync } from "node:fs";
import http from "node:http";
import crypto from "node:crypto";

const PORT = Number(process.env.MOCK_PORT ?? 8788);
const TOKEN = process.env.MOCK_TOKEN ?? "sk-test-local";
let lastPrefixHash = "";

function deck(topic) {
  return [
    { op: "set_title", title: topic },
    { op: "add_slide", after: null, slide: { id: "s-title", layout: "title", eyebrow: "Seed round · 2026", title: "Single-origin coffee, *delivered fresh* from Bali", subtitle: "Kopi Kintamani roasts to order and ships within 48 hours to subscribers across Indonesia.", body: "Founders' pitch · Ubud", media: { icon: "coffee" } } },
    { op: "add_slide", after: "s-title", slide: { id: "s-problem", layout: "content", eyebrow: "The problem", title: "Great beans lose their best weeks on a shelf", body: "Most specialty coffee sold in Indonesia is roasted months before it is brewed.", bullets: [
      { text: "Supermarket coffee is 3-9 months past roast", detail: "Flavor peaks 7-21 days after roasting.", icon: "hourglass" },
      { text: "Farmers capture under 10% of the retail price", detail: "Middlemen take the margin and the story.", icon: "plant" },
      { text: "Subscribers want traceability, not just caffeine", detail: "68% say origin drives their choice.", icon: "map-pin" } ] } },
    { op: "add_slide", after: "s-problem", slide: { id: "s-traction", layout: "stat", eyebrow: "Traction", title: "Early demand is compounding", stats: [
      { value: "1,200", label: "Active subscribers", detail: "Up from 150 in January", icon: "users-three", trend: "up" },
      { value: "38%", label: "Monthly growth", detail: "Six-month average", icon: "trend-up", trend: "up" },
      { value: "4.8", label: "Average rating", detail: "From 900+ reviews", icon: "star" } ] } },
    { op: "add_slide", after: "s-traction", slide: { id: "s-revenue", layout: "chart", eyebrow: "Revenue", title: "Subscription revenue *doubled* since spring", body: "Recurring revenue now covers roasting and fulfilment costs.", bullets: [{ text: "Churn held under 4% per month" }, { text: "Gift subscriptions spike in Q4" }],
      chart: { type: "bar", labels: ["Jan", "Feb", "Mar", "Apr", "May", "Jun"], series: [{ name: "MRR", values: [9, 12, 15, 19, 24, 31] }], unit: "K", caption: "Monthly recurring revenue, USD", highlight: 5 } } },
    { op: "add_slide", after: "s-revenue", slide: { id: "s-model", layout: "two_column", eyebrow: "How it works", title: "From farm to cup in three steps", columns: [
      { title: "Direct trade", body: "We buy cherries from 14 Kintamani farms at 2x the market rate.", icon: "handshake" },
      { title: "Roast to order", body: "Small-batch roasting the day an order ships, never before.", icon: "fire" },
      { title: "48h delivery", body: "Courier partners reach 92% of subscribers within two days.", icon: "truck" } ] } },
    { op: "add_slide", after: "s-model", slide: { id: "s-funds", layout: "chart", eyebrow: "Use of funds", title: "Raising *$500K* to scale roasting", chart: { type: "donut", labels: ["Roastery equipment", "Marketing", "Team", "Working capital"], series: [{ name: "Allocation", values: [40, 25, 20, 15] }] }, bullets: [{ text: "18 months of runway" }, { text: "Target: 5,000 subscribers by end of 2027" }] } },
    { op: "add_slide", after: "s-funds", slide: { id: "s-roadmap", layout: "timeline", eyebrow: "Roadmap", title: "What the round unlocks", bullets: [
      { label: "Q1", text: "New roastery", detail: "3x capacity in Gianyar", icon: "factory" },
      { label: "Q2", text: "Jakarta hub", detail: "Same-day delivery", icon: "buildings" },
      { label: "Q3", text: "Café wholesale", detail: "40 partner cafés", icon: "storefront" },
      { label: "Q4", text: "Export pilot", detail: "Singapore & Australia", icon: "airplane" } ] } },
    { op: "add_slide", after: "s-roadmap", slide: { id: "s-close", layout: "closing", eyebrow: "Join us", title: "Let's put *fresher coffee* in every cup", subtitle: "Raising $500K seed · 18-month runway · 5,000 subscribers target", cta: { text: "hello@kopikintamani.id" } } },
  ];
}

// Freeform slides the way a model would write them (valid), plus a deliberately broken variant.
const HERO = { id: "s-ff-hero", layout: "freeform", background: "aurora", density: "airy", blocks: [
  { type: "shape", shape: "blob", tone: "accent", opacity: 0.3, col: 6, row: 1, w: 7, h: 8, bleed: true },
  { type: "text", variant: "eyebrow", text: "Traction", col: 1, row: 2, w: 5, h: 1 },
  { type: "stat", value: "1,200", label: "Active subscribers, up from 150 in January", size: "mega", col: 1, row: 3, w: 8, h: 3, valign: "center" },
  { type: "text", variant: "lead", text: "Growth is compounding at 38% a month.", col: 1, row: 6, w: 5, h: 2 },
] };
const BENTO = { id: "s-ff-bento", layout: "freeform", blocks: [
  { type: "heading", text: "Why subscribers *stay*", size: "2xl", col: 1, row: 1, w: 8, h: 2 },
  { type: "card", variant: "solid", tone: "accent", col: 1, row: 3, w: 5, h: 5, valign: "end", blocks: [{ type: "icon", icon: "star", size: "2xl" }, { type: "stat", value: "4.8", label: "average rating", size: "4xl", tone: "default" }] },
  { type: "card", col: 6, row: 3, w: 7, h: 2, blocks: [{ type: "heading", text: "Roasted to order", size: "l" }, { type: "text", text: "Beans ship within 48 hours of roasting.", variant: "caption" }] },
  { type: "card", variant: "glass", col: 6, row: 5, w: 3, h: 3, blocks: [{ type: "stat", value: "92%", label: "delivered in 2 days", size: "2xl" }] },
  { type: "card", tone: "inverse", variant: "solid", col: 9, row: 5, w: 4, h: 3, valign: "end", blocks: [{ type: "quote", text: "Better than my local cafe.", author: "Rani", size: "l" }] },
] };
// Invalid on purpose: unknown block type, field not used by the block, and a block that runs off the grid.
const BROKEN = { id: "s-ff-broken", layout: "freeform", blocks: [
  { type: "hologram", col: 1, row: 1, w: 4, h: 2 },
  { type: "heading", text: "Broken", col: 10, row: 1, w: 6, h: 1, value: "3" },
] };


// Whole-deck redesign, shaped like the failures seen in production with a real model (see scripts/fixtures/company-direction-2027.json):
// a heading overlapping a steps block, cards too small for their text, an unsupported layout name, off-spec fields, over-long text.
function redesign(focus, request, retryOf) {
  const by = (id) => focus.find((s) => s.id === id) ?? {};
  const txt = (s) => s.title ?? "";
  const hopeless = { id: "s-closing", layout: "freeform", title: "Solve real problems. Build a resilient business.", subtitle: "Thank you. Let's make 2027 the year we become more capable.", blocks: [{ type: "gallery", col: 1, row: 1, w: 12, h: 8 }] };
  const closing = { id: "s-closing", layout: "closing", title: "Solve real problems. Build a resilient business.", subtitle: "Thank you. Let's make 2027 the year we become more capable.", cta: { text: "Questions and discussion" }, background: "inverse", align: "center" };
  if (retryOf) return { reply: "Fixed the closing slide.", ops: [{ op: "replace_slide", id: "s-closing", slide: closing }] };
  const slides = [
    { id: "s-title", layout: "freeform", background: "gradient", blocks: [
      { type: "badge", text: "Company Direction 2027", col: 1, row: 1, w: 4, h: 1 },
      { type: "heading", text: txt(by("s-title")), size: "4xl", col: 1, row: 2, w: 9, h: 3 },
      { type: "text", text: by("s-title").subtitle, size: "l", col: 1, row: 5, w: 7, h: 2 },
      { type: "shape", shape: "blob", tone: "accent", opacity: 0.25, layer: "back", col: 9, row: 4, w: 5, h: 5 },
    ] },
    { id: "s-forces", layout: "three_pillars", eyebrow: "The Triple Punch", title: txt(by("s-forces")), columns: by("s-forces").columns },
    { id: "s-capability", layout: "freeform", background: "surface", blocks: [
      { type: "heading", text: txt(by("s-capability")), size: "3xl", col: 1, row: 1, w: 12, h: 2 },
      { type: "card", variant: "bogus", padding: 3, tone: "mauve", enter: "zoom-in", col: 1, row: 3, w: 5, h: 4, blocks: [{ type: "heading", text: "From headcount", size: "l" }, { type: "list", items: by("s-capability").columns?.[0]?.bullets?.map((b) => ({ text: b })) ?? [{ text: "x" }], size: "m" }] },
      { type: "card", tone: "accent", variant: "solid", col: 6, row: 3, w: 7, h: 4, blocks: [{ type: "heading", text: "To capability", size: "l" }, { type: "list", items: by("s-capability").columns?.[1]?.bullets?.map((b) => ({ text: b })) ?? [{ text: "y" }], size: "m" }] },
    ] },
    { id: "s-fde", layout: "freeform", blocks: [
      { type: "badge", text: "Developer Transformation", col: 1, row: 1, w: 4, h: 1 },
      { type: "heading", text: txt(by("s-fde")), size: "3xl", col: 1, row: 2, w: 9, h: 2 },
      { type: "steps", items: by("s-fde").bullets, col: 8, row: 2, w: 5, h: 6 },
      { type: "text", text: by("s-fde").body, size: "l", col: 1, row: 4, w: 6, h: 3 },
    ] },
    { id: "s-office", layout: "comparison", variant: "split", title: txt(by("s-office")), comparison: by("s-office").comparison },
    { id: "s-expansion", layout: "freeform", blocks: [
      { type: "heading", text: txt(by("s-expansion")), size: "3xl", col: 1, row: 1, w: 12, h: 2 },
      ...(by("s-expansion").columns ?? []).map((c, i) => ({ type: "card", col: 1 + i * 4, row: 3, w: 4, h: 2, blocks: [{ type: "heading", text: c.title, size: "l" }, { type: "text", text: c.body, size: "m" }] })),
    ] },
    { id: "s-expect", layout: "freeform", background: "inverse", blocks: [
      { type: "heading", text: txt(by("s-expect")), size: "3xl", col: 1, row: 1, w: 12, h: 2 },
      { type: "list", items: by("s-expect").bullets, size: "m", col: 1, row: 3, w: 6, h: 2 },
      { type: "stat", value: "6", label: "habits for 2027", size: "4xl", col: 8, row: 3, w: 4, h: 3 },
    ] },
    /hopeless|retry/i.test(request) ? hopeless : closing,
  ];
  return { reply: "Corrected unsupported layout to `two_column`.", ops: slides.map((slide) => ({ op: "replace_slide", id: slide.id, slide })) };
}

// Whole-deck redesign as a model that follows the visual + arrange guidance would answer it (same synthetic deck).
function visualRedesign(focus) {
  const by = (id) => focus.find((s) => s.id === id) ?? {};
  const ids = ["s-title", "s-forces", "s-capability", "s-fde", "s-office", "s-expansion", "s-expect", "s-closing"];
  const at = (i) => focus[i] ?? {};
  const short = (s, n = 70) => (s && s.length > n ? s.slice(0, n - 1).replace(/[ ,.;:]+\S*$/, "") + "..." : s);
  const f = at(1), c = at(2), d = at(3), o = at(4), e = at(5), x = at(6);
  const forceIcons = ["coins", "robot", "trend-up"];
  const habitIcons = ["target", "lightbulb", "buildings", "megaphone", "coins", "users-three"];
  const slides = [
    { id: at(0).id ?? "s-title", layout: "freeform", arrange: "hero", background: "aurora", density: "airy", blocks: [
      { type: "shape", shape: "blob", tone: "accent", opacity: 0.28, layer: "back", col: 9, row: 2, w: 5, h: 6, bleed: true },
      { type: "text", variant: "eyebrow", text: at(0).eyebrow },
      { type: "heading", text: "Adapt, expand, become *more capable*", size: "4xl" },
      { type: "text", variant: "lead", text: short(at(0).subtitle, 110) },
    ] },
    { id: at(1).id ?? "s-forces", layout: "freeform", arrange: "split", blocks: [
      { type: "text", variant: "eyebrow", text: f.eyebrow },
      { type: "heading", text: "Three forces are *pressuring* our model", size: "3xl" },
      { type: "text", variant: "lead", text: short(f.body, 120) },
      { type: "diagram", variant: "pressure", label: "Headcount model", items: (f.columns ?? []).map((col, i) => ({ text: short(col.title, 34), icon: forceIcons[i] })) },
    ] },
    { id: at(2).id ?? "s-capability", layout: "freeform", arrange: "split", background: "surface", blocks: [
      { type: "text", variant: "eyebrow", text: c.eyebrow },
      { type: "heading", text: "Shift from headcount to *capability*", size: "3xl" },
      { type: "text", variant: "lead", text: short(c.body, 120) },
      { type: "diagram", variant: "beforeafter", items: (c.columns ?? []).map((col, i) => ({ text: col.title.replace(/^(From|To) /, "").replace(/^./, (m) => m.toUpperCase()), detail: short((col.bullets ?? []).join(", "), 60), label: i ? "To" : "From" })) },
    ] },
    { id: at(3).id ?? "s-fde", layout: "freeform", arrange: "split", background: "default", blocks: [
      { type: "text", variant: "eyebrow", text: d.eyebrow },
      { type: "heading", text: "Build engineers who *own outcomes*", size: "3xl" },
      { type: "text", variant: "lead", text: short(d.body, 120) },
      { type: "diagram", variant: "flow", direction: "column", items: (d.bullets ?? []).slice(0, 4).map((b, i) => ({ text: short(b.text, 48), icon: ["users-three", "code", "chart-bar", "rocket"][i] })) },
    ] },
    { id: at(4).id ?? "s-office", layout: "freeform", arrange: "split", background: "inverse", blocks: [
      { type: "text", variant: "eyebrow", text: o.eyebrow },
      { type: "heading", text: "2027 moves toward *office-based* work", size: "3xl" },
      { type: "text", variant: "lead", text: short(o.comparison?.verdict, 120) },
      { type: "diagram", variant: "beforeafter", items: [{ text: "Work from home", detail: short(o.comparison?.left?.points?.[0], 50), label: "Until 2026" }, { text: "Office-based", detail: short(o.comparison?.right?.points?.[0], 50), label: "From 2027" }] },
    ] },
    { id: at(5).id ?? "s-expansion", layout: "freeform", arrange: "split", background: "default", blocks: [
      { type: "text", variant: "eyebrow", text: e.eyebrow },
      { type: "heading", text: "Explore growth beyond *core services*", size: "3xl" },
      { type: "text", variant: "lead", text: "Three adjacent bets built on clients and skills we already have." },
      { type: "diagram", variant: "hub", label: "Our core", items: (e.columns ?? []).map((col, i) => ({ text: col.title.replace(" · GEO", ""), icon: ["shield-check", "map-pin", "sparkle"][i] })) },
    ] },
    { id: at(6).id ?? "s-expect", layout: "freeform", arrange: "cards", background: "surface", blocks: [
      { type: "heading", text: "Everyone helps the company *grow*", size: "2xl" },
      ...(x.bullets ?? []).slice(0, 6).map((b, i) => ({ type: "card", variant: i === 0 ? "solid" : "outline", tone: i === 0 ? "accent" : "default", blocks: [{ type: "icon", icon: habitIcons[i], variant: "chip", size: "l" }, { type: "heading", text: short(b.text, 70), size: "l" }] })),
    ] },
    { id: at(7).id ?? "s-closing", layout: "closing", title: "Solve real problems. Build a resilient business.", subtitle: "Thank you. Let's make 2027 the year we become more capable.", cta: { text: "Questions and discussion" }, background: "accent", align: "center" },
  ];
  return { reply: "Redesigned every slide around a visual: pressure diagram, before/after, flow, hub and icon cards.", ops: slides.map((slide) => ({ op: "replace_slide", id: slide.id, slide })) };
}

function plan(body) {
  const msgs = body.messages ?? body.input ?? [];
  const textOf = (m) => typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => p.text ?? "").join("");
  const sys = msgs.find((m) => m.role === "system" || m.role === "developer");
  const all = msgs.map(textOf).join("\n");
  if (/single word OK/.test(all)) return { text: "OK" };
  // Design-system ingest from an uploaded HTML deck (measurements only, never deck text).
  if (sys && /^You are a design-system analyst/.test(textOf(sys))) {
    const m = JSON.parse((all.match(/<measurements>([\s\S]*?)<\/measurements>/) ?? [, "{}"])[1]);
    const accent = (m.colors?.all ?? []).map((c) => c.value).find((v) => /^#(?!0{6}|f{6})/i.test(v) && v !== m.colors?.background?.[0]?.value) ?? "#ff5a36";
    return { json: {
      name: "Ember Grid", description: "Dark editorial grid with an ember accent and serif display headlines.",
      tokens: { colors: { accent }, typography: { headingFont: "Playfair Display", headingTracking: -0.03 }, layout: { radius: 14 } },
      rules: { typography: ["Display serif for headlines, sans for body.", "Large numerals for KPIs."], layout: ["Three-column card grids.", "Generous outer margin."], do: ["Use the ember accent for one focal element per slide."], dont: ["Don't mix more than two typefaces."] },
      insight: { summary: "Disciplined dark deck: serif display headlines over a three-column card grid.", strengths: ["Tokenized colors via CSS variables", "Clear KPI hierarchy"], components: ["kpi card", "card grid", "hero"], layoutPatterns: ["3-column grid", "full-bleed hero"], qualityScore: 82 },
    } };
  }
  if (sys && /^Summarize this presentation-editing/.test(textOf(sys))) return { text: "User is building a seed pitch deck for a Bali coffee roastery (Kopi Kintamani) raising $500K; asked for a line chart and a blue accent." };
  const last = [...msgs].reverse().find((m) => m.role === "user");
  const userText = textOf(last ?? {});
  // After a rejected patch the last user turn is the error message; keep answering the original request.
  const reqMsg = [...msgs].reverse().find((m) => m.role === "user" && /<request>/.test(textOf(m)));
  const request = ((textOf(reqMsg ?? last ?? {}).match(/<request>([\s\S]*?)<\/request>/) ?? [])[1]) ?? userText;
  const empty = /\(empty deck\)/.test(userText);
  const hadTool = msgs.some((m) => m.role === "tool" || m.type === "function_call_output");
  const files = (userText.match(/<attached_files>(.*?)<\/attached_files>/) ?? [])[1];
  if (empty && files && !hadTool) {
    const f = JSON.parse(files)[0];
    return { tool: { name: "read_file", arguments: JSON.stringify({ file_id: f.id, offset: 0, length: 4000 }) } };
  }
  // PT-13: a 13-slide deck shaped like the reviewed production deck (aurora/gradient/dots/accent backgrounds, two split
  // comparisons, accent-filled cards, a 6-card grid). Its design is decided here, i.e. it ignores design-system rules.
  if (/transformation deck/i.test(request)) {
    const fx = JSON.parse(readFileSync(new URL("./fixtures/transformation-13.json", import.meta.url), "utf8"));
    const existing = JSON.parse((userText.match(/<deck_outline>(.*?)<\/deck_outline>/) ?? [, "[]"])[1] === "(empty deck)" ? "[]" : (userText.match(/<deck_outline>(.*?)<\/deck_outline>/) ?? [, "[]"])[1]);
    const ops = [{ op: "set_title", title: fx.title }, ...(Array.isArray(existing) ? existing : []).map((s) => ({ op: "remove_slide", id: s.id }))];
    let after = null;
    for (const slide of fx.slides) { ops.push({ op: "add_slide", after, slide }); after = slide.id; }
    return { json: { reply: "Drafted the 13-slide transformation deck.", ops } };
  }
  // PT-13: "Fix these" from the studio design check: deterministic fixes for the slides the report names.
  const report = (userText.match(/<consistency_report>([\s\S]*?)<\/consistency_report>/) ?? [])[1];
  if (report) {
    const focusR = JSON.parse((userText.match(/<focus_slides>(.*?)<\/focus_slides>/) ?? [, "[]"])[1]);
    const ops = [];
    let comparisons = 0;
    for (const s of focusR) {
      const set = {};
      if (["aurora", "gradient", "dots", "grid", "accent"].includes(s.background)) set.background = "default";
      if (s.layout === "comparison" && comparisons++ > 0) {
        ops.push({ op: "replace_slide", id: s.id, slide: { id: s.id, layout: "freeform", arrange: "split", blocks: [
          { type: "heading", text: s.title ?? "From today to target", size: "3xl" },
          { type: "diagram", variant: "beforeafter", items: [{ label: "From", text: s.comparison.left.title, detail: s.comparison.left.points.slice(0, 3).join(" · ") }, { label: "To", text: s.comparison.right.title, detail: s.comparison.right.points.slice(0, 3).join(" · ") }] },
        ] } });
        continue;
      }
      if (s.blocks) {
        const cards = s.blocks.filter((b) => b.type === "card");
        let blocks = s.blocks.map((b) => (b.type === "card" && b.variant === "solid" && b.tone === "accent" ? { ...b, variant: "outline" } : b));
        if (cards.length >= 6) blocks = [blocks.find((b) => b.type === "heading") ?? { type: "heading", text: "Overview" }, { type: "list", variant: "icons", items: cards.slice(0, 6).map((c) => ({ text: c.blocks?.find((k) => k.type === "heading")?.text ?? "Item", detail: c.blocks?.find((k) => k.type === "text")?.text })) }].map(({ col, row, w, h, ...b }) => b);
        if (JSON.stringify(blocks) !== JSON.stringify(s.blocks)) { set.blocks = blocks; if (cards.length >= 6) set.arrange = "split"; }
      }
      if (Object.keys(set).length) ops.push({ op: "update_slide", id: s.id, set });
    }
    return { json: { reply: `Fixed ${ops.length} slide${ops.length === 1 ? "" : "s"} from the design check.`, ops } };
  }
  if (empty) return { json: { reply: "I drafted an 8-slide seed pitch: problem, traction stats, revenue chart, model, use of funds, roadmap and a closing ask. Figures come from your brief.", ops: deck("Kopi Kintamani: Seed Pitch") } };
  const focusAll = JSON.parse((userText.match(/<focus_slides>(.*?)<\/focus_slides>/) ?? [, "[]"])[1]);
  const retryMsg = [...msgs].reverse().find((m) => m.role === "user" && /Everything else in your answer was applied/.test(textOf(m)));
  if (/regen\w*.*visual/i.test(request)) {
    const focusDeck = focusAll.length ? focusAll : JSON.parse(readFileSync(new URL("./fixtures/company-direction-2027.json", import.meta.url), "utf8")).slides;
    return { json: visualRedesign(focusDeck) };
  }
  if (/regenerate ulang semuanya/i.test(request)) {
    if (retryMsg && /hopeless/i.test(request)) return { json: { reply: "Fixed.", ops: [{ op: "replace_slide", id: "s-closing", slide: { id: "s-closing", layout: "freeform", title: "Solve real problems. Build a resilient business.", subtitle: "Thank you.", blocks: [{ type: "gallery", col: 1, row: 1, w: 12, h: 8 }] } }] } };
    if (retryMsg) return { json: redesign([], request, true) };
    const focusDeck = focusAll.length ? focusAll : JSON.parse(readFileSync(new URL("./fixtures/company-direction-2027.json", import.meta.url), "utf8")).slides;
    return { json: redesign(focusDeck, request, false) };
  }
  const failedBefore = /could not be applied|Everything else in your answer was applied/.test(textOf([...msgs].reverse().find((m) => m.role === "user") ?? {}));
  if (/invalid block/i.test(request)) {
    return failedBefore
      ? { json: { reply: "Fixed: used a supported block and kept it on the grid.", ops: [{ op: "add_slide", after: null, slide: { ...BENTO, id: "s-ff-fixed" } }] } }
      : { json: { reply: "Adding a gallery slide.", ops: [{ op: "add_slide", after: null, slide: BROKEN }] } };
  }
  if (/alias layout/i.test(request)) return { json: { reply: "Added a bento slide.", ops: [{ op: "add_slide", after: null, slide: { ...BENTO, id: "s-ff-alias", layout: "bento" } }] } };
  if (/freeform/i.test(request)) return { json: { reply: "Added a freeform hero and a bento grid.", ops: [{ op: "add_slide", after: "s-title", slide: HERO }, { op: "add_slide", after: "s-ff-hero", slide: BENTO }] } };
  if (/hero stat/i.test(request)) return { json: { reply: "Updated the hero.", ops: [{ op: "update_slide", id: "s-ff-hero", set: { background: "gradient", blocks: [...HERO.blocks.slice(0, 2), { type: "stat", value: "1,800", label: "Subscribers today", size: "mega", col: 1, row: 3, w: 8, h: 3, valign: "center" }, HERO.blocks[3]] } }] } };
  const focus = JSON.parse((userText.match(/<focus_slides>(.*?)<\/focus_slides>/) ?? [, "[]"])[1]);
  const ops = [];
  const hex = request.match(/#[0-9a-fA-F]{6}/)?.[0];
  if (/accent/i.test(request) && hex) ops.push({ op: "set_tokens", set: { "colors.accent": hex, "colors.chart": [hex, "#f2c14e", "#7fb7a4", "#9d8fd6", "#e8794a"] } });
  const chartSlide = focus.find((s) => s.chart) ?? null;
  if (/line chart/i.test(request) && chartSlide) ops.push({ op: "update_slide", id: chartSlide.id, set: { chart: { ...chartSlide.chart, type: "area" }, title: "MRR more than *tripled* in six months" } });
  if (!ops.length && focus[0]) ops.push({ op: "update_slide", id: focus[0].id, set: { eyebrow: "Updated" } });
  return { json: { reply: ops.length ? `Done: ${ops.map((o) => o.op).join(", ")}.` : "Nothing to change.", ops } };
}

// Recent model requests (local mock only) so e2e tests can assert what Vellum sent, e.g. the <design_system> rules.
const recentRequests = [];
const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const send = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  if (req.url === "/__requests") return send(200, { requests: recentRequests.slice(-20) });
  if ((req.headers.authorization ?? "") !== `Bearer ${TOKEN}`) return send(401, { error: { message: "Incorrect API key provided.", type: "invalid_request_error" } });
  const body = JSON.parse(raw || "{}");
  if (body.model === "does-not-exist") return send(404, { error: { message: `The model ${body.model} does not exist` } });
  const msgs = body.messages ?? body.input ?? [];
  const sys = msgs.find((m) => m.role === "system" || m.role === "developer");
  const sysText = sys ? (typeof sys.content === "string" ? sys.content : JSON.stringify(sys.content)) : "";
  const hash = crypto.createHash("sha256").update(sysText).digest("hex").slice(0, 12);
  const cached = hash === lastPrefixHash ? Math.floor(sysText.length / 4) : 0;
  lastPrefixHash = hash;
  const inTok = Math.ceil(raw.length / 4);
  recentRequests.push({ at: Date.now(), messages: msgs.map((m) => ({ role: m.role, text: typeof m.content === "string" ? m.content : (m.content ?? []).map((x) => x.text ?? "").join("") })) });
  if (recentRequests.length > 50) recentRequests.shift();
  const p = plan(body);
  const containsHtml = /<!doctype html|<section class="slide/i.test(raw);
  console.log(`[mock] ${req.url} model=${body.model} bytes=${raw.length} ~${inTok} tok prefix=${hash}${cached ? " (same prefix -> cache hit)" : ""} tools=${(body.tools ?? []).map((t) => t.function?.name ?? t.name).join(",") || "-"} format=${body.response_format?.type ?? body.text?.format?.type ?? "-"} html_in_request=${containsHtml} -> ${p.tool ? "tool:" + p.tool.name : p.json ? `${p.json.ops?.length ?? 0} ops` : "text"}`);
  const content = p.json ? JSON.stringify(p.json) : p.text ?? "";
  const outTok = Math.ceil(content.length / 4);
  if (req.url.endsWith("/responses")) {
    const output = p.tool ? [{ type: "function_call", call_id: "call_" + Date.now(), name: p.tool.name, arguments: p.tool.arguments }] : [{ type: "message", role: "assistant", content: [{ type: "output_text", text: content }] }];
    return send(200, { id: "resp_mock", output, output_text: p.tool ? "" : content, usage: { input_tokens: inTok, input_tokens_details: { cached_tokens: cached }, output_tokens: outTok } });
  }
  const message = p.tool ? { role: "assistant", content: null, tool_calls: [{ id: "call_" + Date.now(), type: "function", function: p.tool }] } : { role: "assistant", content };
  send(200, { id: "chatcmpl_mock", object: "chat.completion", model: body.model, choices: [{ index: 0, message, finish_reason: p.tool ? "tool_calls" : "stop" }], usage: { prompt_tokens: inTok, prompt_tokens_details: { cached_tokens: cached }, completion_tokens: outTok } });
});
server.listen(PORT, "127.0.0.1", () => console.log(`mock OpenAI-compatible API on http://127.0.0.1:${PORT}/v1 (token ${TOKEN})`));
