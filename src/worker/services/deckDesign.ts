import { and, asc, desc, eq, lte } from "drizzle-orm";
import type { Db } from "../db";
import { schema } from "../db";
import type { Presentation } from "../db/schema";

export type DeckDesign = {
  systemId: string | null;
  name: string | null;
  /** Design system version the deck's snapshot came from (null = no linked design system). */
  version: number | null;
  /** True when version was inferred (deck made before design versions were recorded on decks). */
  inferred: boolean;
  activeVersion: number | null;
  /** The linked design system has a newer active version the owner can apply. */
  newer: boolean;
  /** The design system is still visible to the deck owner (own or global, not in the trash). */
  available: boolean;
  rules: Record<string, unknown>;
};

const NONE: DeckDesign = { systemId: null, name: null, version: null, inferred: false, activeVersion: null, newer: false, available: false, rules: {} };

/**
 * Which design-system version a deck follows, and that version's rules (what the AI is told).
 * Decks made before PT-13 have no design_version: the newest version created before the deck is used,
 * else the first version. Rules always come from the immutable version history, never from a later edit.
 */
export async function deckDesign(db: Db, p: Pick<Presentation, "designSystemId" | "designVersion" | "createdAt" | "userId">): Promise<DeckDesign> {
  if (!p.designSystemId) return NONE;
  const [ds] = await db.select().from(schema.designSystems).where(eq(schema.designSystems.id, p.designSystemId)).limit(1);
  if (!ds) return NONE;
  const versions = schema.designSystemVersions;
  let row: typeof versions.$inferSelect | undefined;
  let inferred = false;
  if (p.designVersion != null) {
    [row] = await db.select().from(versions).where(and(eq(versions.designSystemId, ds.id), eq(versions.version, p.designVersion))).limit(1);
  } else {
    inferred = true;
    [row] = await db.select().from(versions).where(and(eq(versions.designSystemId, ds.id), lte(versions.createdAt, p.createdAt))).orderBy(desc(versions.version)).limit(1);
    if (!row) [row] = await db.select().from(versions).where(eq(versions.designSystemId, ds.id)).orderBy(asc(versions.version)).limit(1);
  }
  const version = row?.version ?? p.designVersion ?? null;
  const available = !ds.deletedAt && (ds.userId === p.userId || ds.visibility === "global");
  return {
    systemId: ds.id, name: ds.name, version, inferred, activeVersion: ds.activeVersion,
    newer: available && version != null && ds.activeVersion > version,
    available, rules: (row?.rules ?? (version == null ? ds.rules : {})) as Record<string, unknown>,
  };
}
