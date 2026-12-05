import type { Fallback, PatchOp } from "../../shared/patch";

/** Words that mean the model is talking about our plumbing, not about the deck. */
const TECHNICAL = /\b(corrected|correction|unsupported|invalid|repair(?:ed)?|retry|retried|validation|schema|json|replace_slide|add_slide|update_slide|set_tokens|op[s]?\b|layout id|fallback)\b|`|\bDone:/i;

export function isTechnicalReply(text: string) {
  return !text.trim() || TECHNICAL.test(text);
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const list = (parts: string[]) => (parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`);

/** Plain-English sentence for the ops that were applied. */
export function describeOps(ops: PatchOp[], slideCount: number): string {
  const count = (k: PatchOp["op"]) => ops.filter((o) => o.op === k).length;
  const replaced = new Set(ops.filter((o) => o.op === "replace_slide").map((o) => (o as { id: string }).id)).size;
  const added = count("add_slide"), removed = count("remove_slide"), moved = count("move_slide");
  const updated = new Set(ops.filter((o) => o.op === "update_slide").map((o) => (o as { id: string }).id)).size;
  if (replaced >= 3 && replaced >= Math.ceil(slideCount * 0.6)) {
    const extra = [added && `added ${plural(added, "slide")}`, removed && `removed ${plural(removed, "slide")}`, count("set_tokens") && "refreshed the colors and fonts"].filter(Boolean) as string[];
    return `Redesigned ${plural(replaced, "slide")}${extra.length ? ` and ${list(extra)}` : ""}.`;
  }
  const parts: string[] = [];
  if (replaced) parts.push(`redesigned ${plural(replaced, "slide")}`);
  if (updated) parts.push(`updated ${plural(updated, "slide")}`);
  if (added) parts.push(`added ${plural(added, "slide")}`);
  if (removed) parts.push(`removed ${plural(removed, "slide")}`);
  if (moved) parts.push(`reordered ${moved === 1 ? "a slide" : plural(moved, "slide")}`);
  if (count("set_tokens")) parts.push("updated the colors, fonts or spacing");
  if (count("set_title")) parts.push("renamed the presentation");
  if (!parts.length) return "Nothing needed to change.";
  const s = list(parts);
  return s.charAt(0).toUpperCase() + s.slice(1) + ".";
}

/**
 * The message shown in the chat. Uses the model's own reply only when it is a clean, short sentence about the deck;
 * otherwise a server-written summary. Technical notes never go here (they are returned separately as `repairs`).
 */
export function composeReply(o: { modelReply: string; applied: PatchOp[]; slideCount: number; retries: number; fallbacks: Fallback[] }): string {
  const reply = o.modelReply.trim();
  const clean = !isTechnicalReply(reply) && reply.length <= 280;
  let main: string;
  if (!o.applied.length && !o.fallbacks.some((f) => f.how === "simplified")) main = clean ? reply : "I did not change anything.";
  else main = clean && o.retries === 0 && !o.fallbacks.length ? reply : describeOps(o.applied, o.slideCount);
  const simplified = o.fallbacks.filter((f) => f.how === "simplified").length;
  const kept = o.fallbacks.filter((f) => f.how !== "simplified").length;
  const tail: string[] = [];
  if (simplified) tail.push(`${plural(simplified, "slide")} got a simpler layout so the text fits cleanly`);
  if (kept) tail.push(`${plural(kept, "slide")} stayed as before because the new design did not fit`);
  return tail.length ? `${main} ${tail.map((x) => x + ".").join(" ")}` : main;
}
