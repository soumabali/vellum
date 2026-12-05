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
