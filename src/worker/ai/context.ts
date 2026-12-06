import { outline, type PresentationDocument } from "../../shared/document";
import type { DesignTokens } from "../../shared/tokens";
import type { Msg, Part } from "./adapter";
import { designSystemContext, DESIGN_CONTEXT_MAX_CHARS, type DesignContextInput } from "../../shared/designUsage";

export const RECENT_TURNS = 6; // messages kept verbatim; older ones are folded into the running summary

export interface ContextInput {
  systemPrefix: string;
  doc: PresentationDocument;
  tokens: DesignTokens;
  activeSlideIds: string[];
  summary: string;
  recent: { role: "user" | "assistant"; content: string }[];
  files: { id: string; name: string; mime: string; charCount: number }[];
  userText: string;
  imageUrls?: string[];
  softInputLimit: number;
  /** The deck's design system (rules + snapshot tokens). Its context outranks older turns and extra focus slides. */
  design?: DesignContextInput | null;
  /** Deterministic consistency report to fix (only when the user asked to fix it). */
  consistency?: string;
}

const estTokens = (s: string) => Math.ceil(s.length / 3.6);

/** Which slides get full JSON: the one being viewed + any mentioned by number or id (+ all if asked and small). */
const WHOLE = /\b(all|every|each|whole|entire|everything|semua(?:nya)?|seluruh(?:nya)?|keseluruhan|throughout)\b/;
const DECKWORD = /\b(slides?|deck|presentations?|presentasi|halaman|tampilan|design|desain|look|style|layout)\b/;
const REDO = /\b(re-?gen\w*|redesign|re-?design|rebuild|restyle|revamp|remake|redo|rework|refresh|u+a?l+a?ng|ulng|ganti (?:tampilan|desain))\b/;
const STRONG_REDO = /\b(re-?gen\w*|redesign|re-?design|restyle|revamp|remake|rebuild|u+a?l+a?ng|ulng)\b/;
/** "all slides", "whole deck", "semuanya", "regenerate everything"... in English or Indonesian. */
export function wantsWholeDeck(lower: string) {
  return /\b(?:whole|entire) deck\b|\bthroughout\b/.test(lower) || (WHOLE.test(lower) && (DECKWORD.test(lower) || REDO.test(lower)));
}
/** True when the user wants every slide redesigned/regenerated. */
export function wantsRedesignAll(text: string) {
  const lower = text.toLowerCase();
  if (!REDO.test(lower) || /\bslides?\s*#?\s*\d/.test(lower)) return false;
  if (wantsWholeDeck(lower)) return true;
  // a short bare "regenerate ulang" / "redesign it" (typos included) with no slide named means the whole deck
  return STRONG_REDO.test(lower) && lower.trim().split(/\s+/).length <= 8 && !/\b(slide|halaman|this|ini|title|judul|chart|heading)\b/.test(lower);
}

export function focusSlides(doc: PresentationDocument, activeIds: string[], userText: string) {
  const ids = new Set(activeIds.filter((id) => doc.slides.some((s) => s.id === id)));
  for (const m of userText.matchAll(/\bslides?\s*#?\s*(\d+)(?:\s*(?:-|to|and|&|,)\s*(\d+))?/gi)) {
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    for (let n = Math.min(a, b); n <= Math.max(a, b) && n - Math.min(a, b) < 12; n++) if (doc.slides[n - 1]) ids.add(doc.slides[n - 1].id);
  }
  for (const s of doc.slides) if (userText.includes(s.id)) ids.add(s.id);
  const lower = userText.toLowerCase();
  if (wantsWholeDeck(lower) && JSON.stringify(doc.slides).length < 90_000) doc.slides.forEach((s) => ids.add(s.id));
  if (/\b(last|final|closing) slide\b/.test(lower) && doc.slides.length) ids.add(doc.slides[doc.slides.length - 1].id);
  if (/\b(first|title|opening) slide\b/.test(lower) && doc.slides.length) ids.add(doc.slides[0].id);
  return doc.slides.filter((s) => ids.has(s.id));
}

/**
 * Builds the layered request:
 *  [system: stable prefix] -> [system: running summary] -> [recent turns verbatim] -> [user: state + request (+ image)]
 * Stable parts come first so provider prompt caching hits as often as possible.
 */
export function buildMessages(input: ContextInput): { messages: Msg[]; focusIds: string[]; estimatedTokens: number } {
  const { doc, tokens } = input;
  let focus = focusSlides(doc, input.activeSlideIds, input.userText);
  let recent = input.recent.slice(-RECENT_TURNS);
  let designCap = DESIGN_CONTEXT_MAX_CHARS;

  const build = () => {
    const design = input.design ? designSystemContext(input.design, designCap) : "";
    const state = [
      `<design_tokens>${JSON.stringify(tokens)}</design_tokens>`,
      `<deck_title>${doc.title}</deck_title>`,
      `<deck_outline>${doc.slides.length ? JSON.stringify(outline(doc)) : "(empty deck)"}</deck_outline>`,
      focus.length ? `<focus_slides>${JSON.stringify(focus)}</focus_slides>` : "",
      input.files.length ? `<attached_files>${JSON.stringify(input.files.map((f) => ({ id: f.id, name: f.name, type: f.mime, chars: f.charCount })))}</attached_files>` : "",
      input.consistency ?? "",
    ].filter(Boolean).join("\n");
    const hint = wantsRedesignAll(input.userText) && doc.slides.length
      ? `\n<hint>Whole-deck redesign: return one replace_slide for each of the ${doc.slides.length} slides (ids ${doc.slides.map((s) => s.id).join(", ")}), keep all content and facts, change the design noticeably and vary layouts. Give most slides a visual element (diagram, meter, chart, stat, icon cards, steps) and turn qualitative lists into visuals (forces -> pressure diagram, from/to -> beforeafter, process -> flow, parallel points -> icon cards). Prefer freeform with arrange (hero|split|cards|bento) and no col/row/w/h so slides are balanced by construction. Keep text within limits.</hint>`
      : "";
    const userParts: Part[] = [{ type: "text", text: `${state}\n\n<request>${input.userText}</request>${hint}` }];
    for (const url of input.imageUrls ?? []) userParts.push({ type: "image", url });
    const messages: Msg[] = [{ role: "system", content: input.systemPrefix }];
    // Stable per deck, so it sits right after the cached prefix.
    if (design) messages.push({ role: "system", content: design });
    if (input.summary) messages.push({ role: "system", content: `<conversation_summary>${input.summary}</conversation_summary>` });
    for (const m of recent) messages.push({ role: m.role, content: m.content });
    messages.push({ role: "user", content: userParts });
    return messages;
  };

  let messages = build();
  let est = estTokens(JSON.stringify(messages));
  // Stay well under the soft limit (gpt-6-luna bills input >272K at 2x): shed focus slides, then turns,
  // and only then shorten the design-system rules.
  while (est > input.softInputLimit && (focus.length > 1 || recent.length > 0 || (input.design && designCap > 1500))) {
    if (focus.length > 1) focus = focus.slice(0, Math.ceil(focus.length / 2));
    else if (recent.length > 0) recent = recent.slice(1);
    else designCap = 1500;
    messages = build();
    est = estTokens(JSON.stringify(messages));
  }
  return { messages, focusIds: focus.map((s) => s.id), estimatedTokens: est };
}
