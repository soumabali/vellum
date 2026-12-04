import { SCHEMA_VERSION, type PresentationDocument } from "./document";

/** A complete sample deck. Used for the no-API-key path ("Insert sample deck") and visual QA. */
export function demoDocument(topic = "Vellum"): PresentationDocument {
  return {
    schema_version: SCHEMA_VERSION,
    title: `${topic}: Q3 Growth Review`,
    slides: [
      { id: "intro", layout: "title", eyebrow: "Quarterly review · Q3 2026", title: "Growth that *compounds*", subtitle: "How three bets turned a flat first half into our strongest quarter yet.", body: "Wayan Sudharmika · Product & Strategy" },
      { id: "kpis", layout: "stat", eyebrow: "The headline", title: "Every core metric moved the right way", stats: [
        { value: "48%", label: "Revenue growth", detail: "Quarter over quarter", icon: "chart-line-up", trend: "up" },
        { value: "3.2x", label: "Pipeline coverage", detail: "Up from 1.9x in Q2", icon: "funnel", trend: "up" },
        { value: "12,480", label: "Active teams", detail: "+2,950 net new", icon: "users-three", trend: "up" },
      ] },
      { id: "chart1", layout: "chart", eyebrow: "Revenue", title: "Momentum built *month after month*", body: "Self-serve upgrades drove most of the lift after the August pricing change.", bullets: [{ text: "September closed 61% above June" }, { text: "Expansion revenue now 38% of new ARR" }],
        chart: { type: "bar", labels: ["Apr", "May", "Jun", "Jul", "Aug", "Sep"], series: [{ name: "Revenue", values: [182, 196, 204, 251, 288, 329] }], unit: "K", caption: "Monthly recognized revenue, USD", highlight: 5 } },
      { id: "sec1", layout: "section", eyebrow: "Part one", title: "What actually worked", subtitle: "Three bets, ranked by impact." },
      { id: "pillars", layout: "two_column", eyebrow: "The three bets", title: "Focus beat volume", body: "We cut eleven initiatives to fund three, and staffed them fully.", columns: [
        { title: "Usage-based pricing", body: "Aligned price with value; removed the seat ceiling for growing teams.", icon: "coins" },
        { title: "Guided onboarding", body: "Time-to-first-deck fell from 3 days to 40 minutes.", icon: "path" },
        { title: "Partner channel", body: "Six agencies now resell; 19% of new logos came through them.", icon: "handshake" },
      ] },
      { id: "steps", layout: "timeline", eyebrow: "Roadmap", title: "Next two quarters", bullets: [
        { label: "Oct", text: "Team spaces", detail: "Shared design systems and roles.", icon: "users" },
        { label: "Nov", text: "Google sign-in", detail: "One-click access for invited members." , icon: "key" },
        { label: "Jan", text: "Voice narration", detail: "Optional spoken track per slide.", icon: "microphone" },
        { label: "Mar", text: "Analytics", detail: "See which slides hold attention.", icon: "chart-pie" },
      ] },
      { id: "vs", layout: "comparison", eyebrow: "Positioning", title: "Why teams switch to us", comparison: {
        left: { title: "Slide editors", points: ["Hours nudging boxes", "Brand drifts per author", "Static, unmeasured decks"] },
        right: { title: "Vellum", points: ["Describe it, get a designed deck", "Design system locked per deck", "Live link with motion & data"] },
        verdict: "Same brand, a tenth of the effort." } },
      { id: "q", layout: "quote", quote: { text: "We rebuilt our board deck in an afternoon and it finally *looked like us*.", author: "Made Ardana", role: "COO, Lumbung Co." } },
      { id: "end", layout: "closing", eyebrow: "Ask", title: "Double down on what *compounds*", subtitle: "Approve two more engineers for guided onboarding in Q4.", cta: { text: "Discuss next steps" } },
    ],
  };
}
