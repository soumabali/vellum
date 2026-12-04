import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db";
import { schema } from "../db";
import type { DesignTokens } from "../../shared/tokens";
import type { RenderAssets, ResolvedIcon } from "../../shared/render";

/**
 * Resolves document asset references to payloads. A reference is either a full id ("lu:rocket",
 * "ua:activity") or a bare name ("rocket") that resolves against the design system's icon pack first,
 * then any other installed icon pack. New packs work without code changes.
 */
export async function resolveAssets(db: Db, refs: string[], tokens: DesignTokens): Promise<RenderAssets> {
  const packs = await db.select({ id: schema.assetPacks.id, kinds: schema.assetPacks.kinds }).from(schema.assetPacks).where(eq(schema.assetPacks.enabled, true));
  const iconPacks = [tokens.icons.pack, ...packs.filter((p) => p.kinds.includes("icon")).map((p) => p.id).filter((id) => id !== tokens.icons.pack)];
  const candidates = new Map<string, string[]>();
  for (const ref of refs) candidates.set(ref, ref.includes(":") ? [ref] : iconPacks.map((p) => `${p}:${ref}`));
  const ids = [...new Set([...candidates.values()].flat())];
  if (!ids.length) return { icons: {}, animations: {} };
  const rows = await db.select({ id: schema.assets.id, kind: schema.assets.kind, payload: schema.assets.payload })
    .from(schema.assets).innerJoin(schema.assetPacks, eq(schema.assetPacks.id, schema.assets.packId))
    .where(and(inArray(schema.assets.id, ids), eq(schema.assetPacks.enabled, true)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: RenderAssets = { icons: {}, animations: {} };
  for (const [ref, cands] of candidates) {
    const hit = cands.map((id) => byId.get(id)).find(Boolean);
    if (!hit?.payload) continue;
    if (hit.kind === "animation") out.animations[hit.id] = (hit.payload as { animationData: unknown }).animationData;
    else if (hit.kind === "icon") out.icons[ref] = hit.payload as unknown as ResolvedIcon;
  }
  return out;
}

/** Compact catalog for the model's stable system prefix: names only, never SVG. */
export async function assetCatalog(db: Db) {
  const rows = await db.select({ id: schema.assets.id, kind: schema.assets.kind, packId: schema.assets.packId, name: schema.assets.name })
    .from(schema.assets).innerJoin(schema.assetPacks, eq(schema.assetPacks.id, schema.assets.packId))
    .where(and(eq(schema.assets.featured, true), eq(schema.assetPacks.enabled, true)))
    .orderBy(schema.assets.id);
  const packs = await db.select({ id: schema.assetPacks.id, name: schema.assetPacks.name, kinds: schema.assetPacks.kinds, license: schema.assetPacks.license })
    .from(schema.assetPacks).where(eq(schema.assetPacks.enabled, true)).orderBy(schema.assetPacks.id);
  return {
    packs,
    icons: rows.filter((r) => r.kind === "icon").map((r) => r.name),
    animations: rows.filter((r) => r.kind === "animation").map((r) => r.id),
  };
}

export async function searchAssets(db: Db, q: string, kind?: string, limit = 60) {
  const rows = await db.select({ id: schema.assets.id, kind: schema.assets.kind, name: schema.assets.name, tags: schema.assets.tags, payload: schema.assets.payload })
    .from(schema.assets).where(kind ? eq(schema.assets.kind, kind as never) : undefined).limit(5000);
  const term = q.toLowerCase().trim();
  return rows
    .filter((r) => !term || r.name.includes(term) || r.tags.some((t) => t.toLowerCase().includes(term)))
    .slice(0, limit);
}
