import type { Db } from "../db";
import { schema } from "../db";
import { migrateDocument, type PresentationDocument } from "../../shared/document";
import { normalizeTokens, type DesignTokens } from "../../shared/tokens";
import { collectAssetRefs, renderDeck, type MotionConfig } from "../../shared/render";
import { resolveAssets } from "./assets";
import { eq } from "drizzle-orm";

let motionCache: Record<string, MotionConfig> | null = null;
async function motionPresets(db: Db) {
  if (!motionCache) {
    const rows = await db.select().from(schema.motionPresets).where(eq(schema.motionPresets.enabled, true));
    motionCache = rows.length ? Object.fromEntries(rows.map((r) => [r.id, r.config as MotionConfig])) : null;
  }
  return motionCache ?? undefined;
}

export async function renderPresentation(db: Db, docInput: unknown, tokensInput: unknown, mode: "preview" | "publish", start?: number) {
  const doc: PresentationDocument = migrateDocument(docInput);
  const tokens: DesignTokens = normalizeTokens(tokensInput);
  const assets = await resolveAssets(db, collectAssetRefs(doc), tokens);
  return renderDeck(doc, tokens, assets, { mode, start, motion: await motionPresets(db) });
}
