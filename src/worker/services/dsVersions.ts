import { and, desc, eq, max } from "drizzle-orm";
import type { Db } from "../db";
import { schema } from "../db";
import type { DesignSystem } from "../db/schema";

export type DsVersion = typeof schema.designSystemVersions.$inferSelect;
type Data = { name: string; description: string; tokens: Record<string, unknown>; rules: Record<string, unknown> };

/** Older rows (or any path that skipped history) get their current state recorded as version 1. */
export async function ensureHistory(db: Db, ds: DesignSystem) {
  const [{ v }] = await db.select({ v: max(schema.designSystemVersions.version) }).from(schema.designSystemVersions).where(eq(schema.designSystemVersions.designSystemId, ds.id));
  if (v != null) return v;
  await db.insert(schema.designSystemVersions).values({ designSystemId: ds.id, userId: ds.userId, version: ds.activeVersion || 1, name: ds.name, description: ds.description, tokens: ds.tokens, rules: ds.rules, source: "backfill" }).onConflictDoNothing();
  return ds.activeVersion || 1;
}

export async function listVersions(db: Db, ds: DesignSystem) {
  await ensureHistory(db, ds);
  return db.select().from(schema.designSystemVersions).where(eq(schema.designSystemVersions.designSystemId, ds.id)).orderBy(desc(schema.designSystemVersions.version));
}

export async function getVersion(db: Db, ds: DesignSystem, version: number) {
  await ensureHistory(db, ds);
  const [v] = await db.select().from(schema.designSystemVersions).where(and(eq(schema.designSystemVersions.designSystemId, ds.id), eq(schema.designSystemVersions.version, version))).limit(1);
  return v ?? null;
}

/** The newest version: the draft when there is one, else the active one. */
export async function latestVersion(db: Db, ds: DesignSystem) {
  return getVersion(db, ds, ds.draftVersion ?? ds.activeVersion);
}

/**
 * Appends a version. activate=true makes it the live version (row updated, new decks use it);
 * otherwise it becomes the draft (row unchanged, so decks and the app keep the active version).
 */
export async function addVersion(db: Db, ds: DesignSystem, data: Data, opts: { source: string; activate: boolean; createdBy?: string; note?: string }) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const top = await ensureHistory(db, ds);
    const [{ v }] = await db.select({ v: max(schema.designSystemVersions.version) }).from(schema.designSystemVersions).where(eq(schema.designSystemVersions.designSystemId, ds.id));
    const version = Math.max(top, v ?? 0) + 1;
    const ins = await db.insert(schema.designSystemVersions).values({
      designSystemId: ds.id, userId: ds.userId, version, name: data.name, description: data.description, tokens: data.tokens, rules: data.rules,
      source: opts.source, createdBy: (opts.createdBy ?? "").slice(0, 120), note: (opts.note ?? "").slice(0, 300),
    }).onConflictDoNothing().returning();
    if (!ins.length) continue; // concurrent writer took this number; retry
    const set: Partial<typeof schema.designSystems.$inferInsert> = opts.activate
      ? { name: data.name, description: data.description, tokens: data.tokens, rules: data.rules, activeVersion: version, updatedAt: new Date() }
      : { draftVersion: version, updatedAt: new Date() };
    const [row] = await db.update(schema.designSystems).set(set).where(eq(schema.designSystems.id, ds.id)).returning();
    return { version: ins[0], designSystem: row };
  }
  throw new Error("Could not save a new version, try again.");
}

/** Activating the draft promotes it; activating any other version restores it as a new active version. */
export async function activateVersion(db: Db, ds: DesignSystem, version: number) {
  const v = await getVersion(db, ds, version);
  if (!v) return null;
  if (version === ds.draftVersion) {
    const [row] = await db.update(schema.designSystems).set({ name: v.name, description: v.description, tokens: v.tokens, rules: v.rules, activeVersion: version, draftVersion: null, updatedAt: new Date() }).where(eq(schema.designSystems.id, ds.id)).returning();
    return { designSystem: row, version: v, restored: false };
  }
  if (version === ds.activeVersion) return { designSystem: ds, version: v, restored: false };
  const r = await addVersion(db, ds, v, { source: "restore", activate: true, note: `Restored from version ${version}` });
  return { ...r, restored: true };
}

export async function discardDraft(db: Db, ds: DesignSystem) {
  const [row] = await db.update(schema.designSystems).set({ draftVersion: null, updatedAt: new Date() }).where(eq(schema.designSystems.id, ds.id)).returning();
  return row;
}

/** First version of a brand-new design system. */
export async function recordCreate(db: Db, ds: DesignSystem, source: string, createdBy = "") {
  await db.insert(schema.designSystemVersions).values({ designSystemId: ds.id, userId: ds.userId, version: 1, name: ds.name, description: ds.description, tokens: ds.tokens, rules: ds.rules, source, createdBy }).onConflictDoNothing();
}
