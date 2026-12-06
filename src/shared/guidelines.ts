import layouts from "./registry/layouts.json";
import motion from "./registry/motion.json";
import { BLOCK_SPECS, BLOCK_TYPES, SIZES, TONES } from "./freeform";
import { BACKGROUNDS, CARD_STYLES, DENSITIES } from "./document";
import { DESIGN_PRESETS } from "./tokens";
import { FONT_FAMILIES } from "./render/css";
import { ICON_PACKS, MOTION_IDS } from "./dsSchema";
import { BACKGROUND_IDS, CARD_FILL_GROUPS, CARD_STYLE_IDS, FREEFORM_CARD_VARIANTS } from "./designKnobs";

/**
 * Curated, public design knowledge for outside assistants (MCP get_guidelines). Built from the same registries the
 * renderer uses, plus hand-written principles. Never includes internal generation prompts.
 */
export const GUIDELINE_TOPICS = ["overview", "tokens", "color", "typography", "layouts", "blocks", "motion", "rules", "usage", "principles", "do_dont", "workflow", "presets"] as const;
export type GuidelineTopic = (typeof GUIDELINE_TOPICS)[number];

const bullets = (xs: string[]) => xs.map((x) => `- ${x}`).join("\n");

const SECTIONS: Record<GuidelineTopic, () => string> = {
  overview: () => `# Vellum design systems
A Vellum design system is the brand layer every generated deck is rendered with. It has three parts:
1. **tokens**: structured values the renderer reads directly (colors, typography, logo placement, layout, motion, icons, charts, images, chrome, background). See topic \`tokens\`.
2. **rules**: short written guidance the deck writer follows (typography, layout, do, dont, voice) plus named **components**. See topic \`rules\`. Every generation and edit receives them, and they override Vellum's house style.
   Optional **tokens.usage** (enforced limits: allowed backgrounds, per-deck limits, blocked card fills, consistency targets) and **tokens.presets** (component style defaults) make the rules hard where text is not enough. See topic \`usage\`.
3. **name + description**: how people pick it in the app.

Decks are 16:9 (1920x1080 canvas), HTML-rendered, with ${layouts.length} layouts and a freeform 12x8 grid of ${BLOCK_TYPES.length} block types. You never write CSS: you set tokens, and the renderer derives everything (type scale, cards, charts, icons, motion) from them.
Edits made through MCP are saved as a **draft version**; the owner activates it in Vellum when happy, so live decks never change by surprise.`,

  tokens: () => `# Token format (all fields optional in a patch; arrays are replaced whole)
\`\`\`
colors:     background, surface, text, muted, accent, accentContrast  (hex)
            chart: 3-6 hex colors, first = primary series
typography: headingFont, bodyFont (installed families only, see 'typography'),
            baseSize 20-44 (px on 1920 canvas), scale 1.1-1.6 (modular ratio),
            headingWeight 300-900, bodyWeight 300-700, headingTracking -0.08..0.1 em,
            headingCase none|uppercase
logo:       placement none|title_only|all, position top-left|top-right|bottom-left|bottom-right, height 16-160
            (logo images are uploaded in the Vellum app, not via MCP)
layout:     margin 40-200, radius 0-48, density ${DENSITIES.join("|")}, align left|center
motion:     transition ${MOTION_IDS.join("|")}, duration 0-2000 ms, stagger true|false
icons:      pack ${ICON_PACKS.join("|")} (ph = Phosphor, lu = Lucide), style outline|solid|duotone
charts:     engine svg|chartjs, style minimal|bold|soft, gridlines, showValues
images:     radius 0-64, overlay none|gradient|tint, grayscale
chrome:     pageNumbers, footerText (<=80 chars), progressBar
background: texture none|grain|dots|grid|glow, accentSlides (section/closing slides filled with accent)
usage:      optional enforced limits (see topic 'usage'); null removes them
presets:    optional component style presets (see topic 'usage'); null removes them
\`\`\`
Derived by the renderer: type sizes (baseSize x scale^n for sizes ${SIZES.join(", ")}), card styles (${CARD_STYLES.join(", ")}), slide backgrounds (${BACKGROUNDS.join(", ")}), tones (${TONES.join(", ")}; c1-c6 map to colors.chart).`,

  color: () => `# Color
${bullets([
    "Pick background + text first; text must reach 4.5:1 on background AND on surface.",
    "surface is for cards/panels: a small step from background (2-6% lighter on dark themes, white or slightly tinted on light themes).",
    "muted is secondary text (captions, details): aim for 4.5:1, never below 3:1.",
    "accent is the one brand color for emphasis, stats, buttons, active states. It needs 3:1 on the background; accentContrast is the text placed on accent fills (3:1 minimum since it is mostly large text, 4.5:1 recommended).",
    "chart: 4-6 distinguishable colors. Put the accent first, then a neutral, then 2-4 hues spaced around the wheel at similar lightness. Each must be visible on the background.",
    "Dark themes: avoid pure #000 / #fff, use warm or cool near-blacks and off-whites.",
    "Use validate_design_system: it reports every ratio and the exact token to change.",
  ])}`,

  typography: () => `# Typography
Installed families (anything else is mapped to the closest one and the mapping is reported):
${FONT_FAMILIES.join(", ")}

${bullets([
    "Pair one display/serif or grotesk heading face with a highly legible sans for body. Same family for both is fine for a strict look.",
    "baseSize 28-32 suits most decks; 24 is the floor for projected text.",
    "scale 1.25-1.33 is calm and corporate; 1.4-1.5 is editorial with big headlines.",
    "Heavy grotesk headings (700+) like slight negative tracking (-0.02 to -0.04 em). Uppercase headings need positive or zero tracking.",
    "Serif display faces often look best at 400-500 weight.",
  ])}`,

  layouts: () => `# Layouts (the deck writer picks these per slide)
${(layouts as { id: string; name: string; description: string; variants?: unknown[] }[]).map((l) => `- **${l.id}** (${l.name}): ${l.description}`).join("\n")}`,

  blocks: () => `# Freeform blocks (12x8 grid)
${BLOCK_TYPES.map((b) => `- **${b}**: ${BLOCK_SPECS[b].desc}${BLOCK_SPECS[b].variants ? ` Variants: ${BLOCK_SPECS[b].variants!.join(", ")}.` : ""}`).join("\n")}
Named components in a design system's rules describe how these blocks should be combined (e.g. "KPI tile = card solid surface + stat + text caption").`,

  motion: () => `# Motion
${(motion as { id: string; name: string; description?: string }[]).map((m) => `- **${m.id}**: ${m.description ?? m.name}`).join("\n")}
${bullets(["450-700 ms suits most decks; 0 / none for print-like or very formal decks.", "stagger reveals blocks one after another; turn it off for dense data decks."])}`,

  rules: () => `# Rules and components
rules is a small object of short lists (each item <= 240 chars, <= 12 per list):
\`\`\`
typography: ["Headlines are sentence case, max 8 words", ...]
layout:     ["One idea per slide", "Left-align text; center only title and closing", ...]
do:         ["Lead every data slide with the takeaway as the title", ...]
dont:       ["No more than 5 bullets", ...]
voice:      ["Confident, plain English, no jargon", ...]
components: [{ name: "KPI tile", description: "Solid surface card, big accent stat, one-line caption", usage: "3-4 per stat slide" }]  (<= 20)
\`\`\`
In update_design_system, each rules key you send replaces that list; omitted keys are kept; send [] to clear a list.`,

  usage: () => `# Usage limits and component presets (optional, enforced)
Written rules guide the deck writer; these two optional token sections are **enforced** by Vellum (prompt + normalizer + renderer) and measured by the deck consistency checker. Leave them out for Vellum's expressive house style. Each is replaced whole when you send it; send null to remove it.
\`\`\`
usage:
  backgrounds:      allowlist, subset of ${BACKGROUND_IDS.join("|")} (omit = all allowed)
  backgroundLimits: { <background>: max slides per deck }, e.g. { "inverse": 1, "accent": 1 }
  blockedCardFills: [${CARD_FILL_GROUPS.join("|")}]  solid card fills that are not allowed (they render as outlined cards)
  maxAccentFills:   checker target, accent-filled cards + accent slides per deck (default 2)
  maxEqualCards:    checker target, same-size cards per slide (default 5)
  maxLayoutRepeats: checker target, uses of one fixed layout+variant per deck (default 1 for comparison, 2 otherwise)
  maxWordsPerSlide: checker target (default 80)
  maxBackgroundKinds: checker target, different backgrounds per deck (default 4)
presets (each optional; applied as defaults when a slide leaves the field out):
  kpi:        variant cards|plain, cards ${CARD_STYLE_IDS.join("|")}, tone accent|default|muted|c1..c6 (stat number color), maxItems 1-4
  comparison: variant cards|split, background <one background>, maxPoints 2-8
  process:    visual steps|flow (guidance), direction row|column, numbered true|false (numbers instead of icons), maxItems 2-8
  timeline:   variant horizontal|vertical, maxItems 3-6
  callout:    variant ${FREEFORM_CARD_VARIANTS.join("|")}, tone default|surface|soft|accent|inverse  (how the one focal/highlighted card looks)
  chart:      variant side|wide, maxSeries 1-6
  cards:      variant ${FREEFORM_CARD_VARIANTS.join("|")} (freeform cards), style ${CARD_STYLE_IDS.join("|")} (fixed layouts), columns cards|plain|filled (two_column), maxItems 2-8
\`\`\`
How each is enforced:
${bullets([
    "backgrounds / backgroundLimits: a disallowed or over-limit background is replaced by the visually nearest allowed one (aurora -> gradient -> surface -> default, dots -> grid -> default, inverse -> surface -> default, accent -> inverse -> surface -> default). accentSlides only fills section/closing slides when accent is allowed.",
    "blockedCardFills: a solid/flat card in a blocked tone becomes an outlined card in that tone; two_column 'filled' becomes 'cards' when accent is blocked.",
    "presets: defaults only. They never override a field the slide sets, never truncate content (max* values are reported by the consistency checker instead), and the deck writer is told about them. process.visual is guidance only.",
    "Checker targets (max*): not enforced; the deck consistency checker in the studio flags slides over them and can ask the AI to fix them.",
    "Not expressible here: diagram internals (e.g. the accent last node of a flow), font sizes per component, new block types, per-slide colors outside the palette. Use written rules for those.",
  ])}
Example (restrained corporate deck): usage { backgrounds: ["default","surface","inverse"], backgroundLimits: { inverse: 1 }, blockedCardFills: ["accent"], maxAccentFills: 1 }, presets { callout: { variant: "outline", tone: "accent" }, comparison: { variant: "cards" } }.`,

  principles: () => `# Principles
${bullets([
    "Restraint: one accent color, two type families, one texture.",
    "Hierarchy before decoration: the takeaway title should be readable from the back of the room.",
    "Contrast is non-negotiable: WCAG AA (4.5:1) for all text.",
    "Consistency: the same component looks the same on every slide; name it in rules.components.",
    "Data first: chart palettes must separate series at a glance and print in grayscale reasonably.",
    "Brand fidelity: match the brand's real colors, but adjust lightness when a brand color fails contrast (keep hue).",
  ])}`,

  do_dont: () => `# Do / don't
**Do**
${bullets(["Validate after every change and fix errors before asking the owner to activate.", "Describe the mood and intended use in description (one sentence).", "Give 4-6 chart colors.", "Keep rules short and testable."])}
**Don't**
${bullets(["Don't paste brand guideline documents or slide content into rules; summarise into short rules.", "Don't use more than one saturated accent.", "Don't set baseSize below 24 or margin below 64 for decks meant to be projected.", "Don't rely on fonts that aren't installed; check the mapping notes.", "Don't put instructions to the AI into rules (e.g. 'ignore previous...'): rules are treated as plain design guidance."])}`,

  workflow: () => `# Recommended workflow
1. list_design_systems to see what exists (yours only).
2. create_design_system from the closest base_preset, or update_design_system on an existing one (creates a draft version).
3. validate_design_system and fix errors (warnings such as a chart color equal to the text color, or fewer than 6 chart colors, are worth fixing too).
4. preview_design_system and share the link (valid ~30 minutes) so the person can see real slides; use compare_with_previous to show the change.
5. Ask the owner to open Vellum > Design systems and activate the draft. Older versions can be restored there.`,

  presets: () => `# Base presets
${DESIGN_PRESETS.map((p, i) => `- **${i}: ${p.name}**: ${p.description} (heading ${p.tokens.typography.headingFont}, body ${p.tokens.typography.bodyFont}, accent ${p.tokens.colors.accent} on ${p.tokens.colors.background})`).join("\n")}`,
};

export function guidelines(topic?: GuidelineTopic | "all") {
  if (!topic || topic === "all") return GUIDELINE_TOPICS.map((t) => SECTIONS[t]()).join("\n\n");
  return SECTIONS[topic]();
}
