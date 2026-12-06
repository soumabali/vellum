// Prints sha256 of rendered decks (fixtures x presets). Used to prove a design system without the PT-13 fields renders byte-identically.
//   npx tsx scripts/golden-render.mts > scripts/fixtures/golden-render.json
import fs from "node:fs";
import crypto from "node:crypto";
import { migrateDocument } from "../src/shared/document";
import { DESIGN_PRESETS, normalizeTokens } from "../src/shared/tokens";
import { renderDeck } from "../src/shared/render/index";
import { buildMessages } from "../src/worker/ai/context";

export const GOLDEN_DECKS = ["../scripts/showcase-deck.json", "./fixtures/company-direction-2027.json", "./fixtures/transformation-13.json"];
export function goldenHashes() {
  const out: Record<string, string> = {};
  for (const f of GOLDEN_DECKS) {
    const raw = JSON.parse(fs.readFileSync(new URL(f, import.meta.url), "utf8"));
    const doc = migrateDocument(raw.document ?? raw);
    DESIGN_PRESETS.forEach((p, i) => {
      const html = renderDeck(doc, normalizeTokens(p.tokens), { icons: {}, animations: {} } as any, { mode: "publish" } as any);
      out[`${f.split("/").pop()}#${i}`] = crypto.createHash("sha256").update(html).digest("hex");
    });
  }
  // AI request for a deck whose design system has no rules: must not change.
  const doc = migrateDocument(JSON.parse(fs.readFileSync(new URL("./fixtures/transformation-13.json", import.meta.url), "utf8")));
  const ctx = buildMessages({ systemPrefix: "SYS", doc, tokens: normalizeTokens(DESIGN_PRESETS[2].tokens), activeSlideIds: [doc.slides[2].id], summary: "", recent: [{ role: "user", content: "hi" }, { role: "assistant", content: "ok" }], files: [], userText: "make slide 3 bolder", softInputLimit: 200000 } as any);
  out["context#no-rules"] = crypto.createHash("sha256").update(JSON.stringify(ctx.messages)).digest("hex");
  return out;
}
if (process.argv[1]?.endsWith("golden-render.mts")) console.log(JSON.stringify(goldenHashes(), null, 1));
