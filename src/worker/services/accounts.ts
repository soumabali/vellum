import { count, eq } from "drizzle-orm";
import type { Db } from "../db";
import type { Env } from "../env";
import { schema } from "../db";
import { deleteUploadObjects } from "./uploads";

/** Counts of rows that will be removed with the user (including trash). */
export async function accountAssetCounts(db: Db, userId: string) {
  const [{ presentations }] = await db.select({ presentations: count() }).from(schema.presentations).where(eq(schema.presentations.userId, userId));
  const [{ designSystems }] = await db.select({ designSystems: count() }).from(schema.designSystems).where(eq(schema.designSystems.userId, userId));
  return { presentations: Number(presentations), designSystems: Number(designSystems) };
}

/**
 * Same data effect as self-delete: published snapshots and uploaded HTML leave R2,
 * then the user row is deleted (cascades decks, design systems, chat, settings,
 * sessions, MCP grants/PATs). Vellum template copies owned by another user stay.
 * Insight notes remain (user_id is set null).
 */
export async function deleteUserAccount(env: Env, db: Db, userId: string) {
  const rows = await db.select({ key: schema.presentations.publishedKey }).from(schema.presentations).where(eq(schema.presentations.userId, userId));
  for (const r of rows) if (r.key) await env.BUCKET.delete(r.key);
  const ups = await db.select().from(schema.uploads).where(eq(schema.uploads.userId, userId));
  for (const u of ups) await deleteUploadObjects(env, db, u);
  await db.delete(schema.users).where(eq(schema.users.id, userId));
}
