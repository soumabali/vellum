import type { Slide } from "./document";

/**
 * One minimal, valid example slide per layout (and several for freeform). Served to the model by the
 * layout_example tool and used by the sample deck + tests. Every example is validated in scripts/e2e.mjs.
 */
type Ex = Omit<Slide, "id"> & { id?: string };

export const FREEFORM_EXAMPLES: Record<string, Ex> = {
  hero: {
    layout: "freeform", background: "aurora", density: "airy",
    blocks: [
      { type: "shape", shape: "blob", tone: "accent", opacity: 0.32, col: 6, row: 1, w: 7, h: 8, bleed: true },
      { type: "shape", shape: "ring", tone: "c2", opacity: 0.6, col: 10, row: 5, w: 3, h: 3 },
      { type: "text", variant: "eyebrow", text: "Q3 results", col: 1, row: 2, w: 5, h: 1 },
      { type: "stat", value: "48%", label: "Revenue growth after the pricing change", size: "mega", col: 1, row: 3, w: 7, h: 3, valign: "center" },
      { type: "text", variant: "lead", text: "Self-serve upgrades carried the quarter; enterprise stayed flat.", col: 1, row: 6, w: 5, h: 2 },
      { type: "badge", text: "vs Q2", icon: "trend-up", col: 10, row: 2, w: 2, h: 1 },
    ],
  },
  bento: {
    layout: "freeform",
    blocks: [
      { type: "heading", text: "Why teams switch to *Northwind*", size: "2xl", col: 1, row: 1, w: 7, h: 2 },
      { type: "card", variant: "solid", tone: "accent", col: 1, row: 3, w: 5, h: 5, valign: "end", blocks: [
        { type: "icon", icon: "rocket", size: "2xl" },
        { type: "stat", value: "3x", label: "faster onboarding", size: "4xl", tone: "default" },
      ] },
      { type: "card", col: 6, row: 3, w: 4, h: 2, blocks: [
        { type: "heading", text: "One workspace", size: "l" },
        { type: "text", text: "Docs, tasks and chat in a single place.", variant: "caption" },
      ] },
      { type: "card", variant: "glass", col: 10, row: 3, w: 3, h: 2, blocks: [{ type: "stat", value: "99.9%", label: "uptime", size: "2xl" }] },
      { type: "card", tone: "inverse", variant: "solid", col: 6, row: 5, w: 7, h: 3, direction: "row", valign: "center", blocks: [
        { type: "icon", icon: "shield-check", size: "2xl", variant: "chip" },
        { type: "text", text: "SOC 2 Type II and SSO on every plan, no enterprise upsell.", size: "l" },
      ] },
    ],
  },
  infographic: {
    layout: "freeform", background: "dots",
    blocks: [
      { type: "text", variant: "eyebrow", text: "How it works", col: 1, row: 1, w: 6, h: 1 },
      { type: "heading", text: "From request to *refund* in four steps", size: "3xl", col: 1, row: 2, w: 9, h: 2 },
      { type: "steps", items: [
        { label: "Day 0", text: "Customer asks", detail: "Form or email", icon: "mail" },
        { label: "Day 1", text: "Auto-triage", detail: "Rules route it", icon: "funnel" },
        { label: "Day 2", text: "Agent review", detail: "One click approve", icon: "user-check" },
        { label: "Day 3", text: "Money back", detail: "Original payment method", icon: "wallet" },
      ], col: 1, row: 4, w: 12, h: 2 },
      { type: "card", variant: "flat", col: 1, row: 7, w: 12, h: 2, direction: "row", valign: "center", blocks: [
        { type: "stat", value: "72h", label: "median time to refund", size: "2xl" },
        { type: "divider", direction: "column" },
        { type: "stat", value: "-64%", label: "support tickets", size: "2xl", tone: "c2" },
        { type: "divider", direction: "column" },
        { type: "stat", value: "4.8", label: "customer rating", size: "2xl", tone: "c3" },
      ] },
    ],
  },
  // Arranged slides: no col/row/w/h, the engine composes them (balanced by construction).
  arranged_split: {
    layout: "freeform", arrange: "split", background: "default",
    blocks: [
      { type: "text", variant: "eyebrow", text: "The business context" },
      { type: "heading", text: "Three forces are *pressing* our model", size: "3xl" },
      { type: "text", variant: "lead", text: "Each one squeezes margin from a different side." },
      { type: "diagram", variant: "pressure", label: "Our model", items: [{ text: "Cautious spending", icon: "coins" }, { text: "Changing demand", icon: "robot" }, { text: "Rising labor costs", icon: "trend-up" }] },
    ],
  },
  arranged_cards: {
    layout: "freeform", arrange: "cards", background: "surface",
    blocks: [
      { type: "heading", text: "Where we will *grow* in 2027", size: "2xl" },
      { type: "card", blocks: [{ type: "icon", icon: "shield-check", variant: "chip", size: "l" }, { type: "heading", text: "Cybersecurity", size: "l" }, { type: "text", text: "Assessments, consulting and managed services.", variant: "caption" }] },
      { type: "card", variant: "solid", tone: "accent", blocks: [{ type: "icon", icon: "map-pin", variant: "chip", size: "l" }, { type: "heading", text: "Geospatial", size: "l" }, { type: "text", text: "Mapping and location-based solutions.", variant: "caption" }] },
      { type: "card", blocks: [{ type: "icon", icon: "compass", variant: "chip", size: "l" }, { type: "heading", text: "Emdash", size: "l" }, { type: "text", text: "Expand what is already working.", variant: "caption" }] },
    ],
  },
  arranged_bento: {
    layout: "freeform", arrange: "bento", background: "default",
    blocks: [
      { type: "heading", text: "Engineers who own *outcomes*", size: "2xl" },
      { type: "diagram", variant: "flow", items: [{ text: "Understand", icon: "magnifying-glass" }, { text: "Design", icon: "palette" }, { text: "Build", icon: "code" }, { text: "Own the result", icon: "target" }] },
      { type: "meter", variant: "ring", value: "72%", label: "Teams with a business owner" },
      { type: "stat", value: "2.1x", label: "revenue per head target", detail: "by end of 2027" },
    ],
  },
  visual_meters: {
    layout: "freeform", arrange: "cards", background: "default",
    blocks: [
      { type: "heading", text: "We are *most of the way* there", size: "2xl" },
      { type: "meter", variant: "ring", value: "72%", label: "Engineers owning outcomes" },
      { type: "meter", variant: "pictogram", value: "7/10", icon: "user", label: "7 of 10 teams hybrid" },
      { type: "meter", variant: "gauge", value: "64%", label: "Utilisation", detail: "Target 75%" },
    ],
  },
  visual_before_after: {
    layout: "freeform", arrange: "split", background: "inverse",
    blocks: [
      { type: "text", variant: "eyebrow", text: "Developer transformation" },
      { type: "heading", text: "From *headcount* to capability", size: "3xl" },
      { type: "text", variant: "lead", text: "We stop selling hours and start selling outcomes." },
      { type: "diagram", variant: "beforeafter", items: [{ text: "Headcount", detail: "Hire to fill tickets", label: "From" }, { text: "Capability", detail: "Teams that own outcomes", label: "To" }] },
    ],
  },
};

export const LAYOUT_EXAMPLES: Record<string, Ex> = {
  title: { layout: "title", variant: "split", eyebrow: "Annual review", title: "Building *calmer* software", subtitle: "What we learned shipping in 2026", body: "Mira Chen | Product", media: { icon: "sparkle" } },
  section: { layout: "section", eyebrow: "Part two", title: "Where the *money* went", align: "left" },
  content: { layout: "content", variant: "cards", title: "Three bets for next year", bullets: [{ text: "Faster onboarding", detail: "Cut setup to 5 minutes", icon: "rocket" }, { text: "Team spaces", detail: "Shared context by default", icon: "users" }, { text: "Public API", detail: "Let customers build on us", icon: "plug" }] },
  two_column: { layout: "two_column", variant: "filled", title: "Three pillars", columns: [{ title: "Speed", body: "Under 100ms everywhere.", icon: "zap" }, { title: "Trust", body: "Audited and encrypted.", icon: "shield-check" }, { title: "Craft", body: "Details people notice.", icon: "gem" }] },
  image_text: { layout: "image_text", variant: "split", title: "Designed for the *field*", body: "Rugged, glove-friendly, readable in sunlight.", media: { icon: "tractor", side: "right" }, bullets: [{ text: "IP67 rated" }, { text: "12 hour battery" }] },
  quote: { layout: "quote", align: "left", quote: { text: "It paid for itself in the first month.", author: "Dana Ortiz", role: "COO, Fieldly" } },
  stat: { layout: "stat", variant: "cards", title: "The year in numbers", stats: [{ value: "2.4M", label: "Active users", icon: "users", trend: "up" }, { value: "98%", label: "Retention", icon: "heart" }, { value: "41", label: "Countries", icon: "globe" }] },
  chart: { layout: "chart", variant: "wide", title: "Signups doubled after launch", chart: { type: "bar", labels: ["Q1", "Q2", "Q3", "Q4"], series: [{ name: "Signups", values: [120, 180, 260, 410] }], unit: "k", highlight: 3 } },
  comparison: { layout: "comparison", variant: "split", title: "Before and after", comparison: { left: { title: "Before", points: ["Manual reports", "3 day delay"], tone: "negative" }, right: { title: "After", points: ["Live dashboard", "Instant answers"], tone: "positive" }, verdict: "Same team, a tenth of the effort." } },
  timeline: { layout: "timeline", variant: "vertical", title: "Roadmap", bullets: [{ label: "Q1", text: "Beta", detail: "50 teams" }, { label: "Q2", text: "Launch", detail: "Public release" }, { label: "Q3", text: "Scale", detail: "Self-serve billing" }] },
  closing: { layout: "closing", align: "center", title: "Let's build it *together*", subtitle: "Questions and feedback welcome", cta: { text: "hello@example.com" } },
  freeform: FREEFORM_EXAMPLES.hero,
};
