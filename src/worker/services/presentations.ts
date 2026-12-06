import { and, eq, gt, sql, desc, isNull } from "drizzle-orm";
import type { Db } from "../db";
import { schema } from "../db";
import type { PresentationDocument } from "../../shared/document";
import type { DesignTokens } from "../../shared/tokens";

/** Trashed decks are invisible to every route except restore / delete-forever (includeDeleted). */
export async function getOwned(db: Db, userId: string, id: string, opts: { includeDeleted?: boolean } = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [p] = await db.select().from(schema.presentations)
    .where(and(eq(schema.presentations.id, id), eq(schema.presentations.userId, userId), opts.includeDeleted ? undefined : isNull(schema.presentations.deletedAt))).limit(1);
  return p ?? null;
}

/**
 * Writes a new revision after the current pointer (dropping any redo branch) and moves the
 * presentation to it. Undo/redo just moves the pointer; no model call involved.
 */
export async function commitRevision(db: Db, p: { id: string; userId: string; revision: number }, doc: PresentationDocument, tokens: DesignTokens,
  source: "create" | "ai" | "manual" | "restore", opts: { label?: string; patch?: unknown; messageId?: string; designVersion?: number | null } = {}) {
  const next = p.revision + 1;
  await db.delete(schema.presentationRevisions).where(and(eq(schema.presentationRevisions.presentationId, p.id), gt(schema.presentationRevisions.revision, p.revision)));
  // design_version travels with every revision (copied from the deck unless this commit changes it) so undo restores it.
  const designVersion = opts.designVersion !== undefined ? opts.designVersion
    : sql<number | null>`(select ${schema.presentations.designVersion} from ${schema.presentations} where ${schema.presentations.id} = ${p.id})`;
  await db.insert(schema.presentationRevisions).values({
    userId: p.userId, presentationId: p.id, revision: next, document: doc, designSnapshot: tokens, source, designVersion,
    label: opts.label ?? "", patch: opts.patch ?? null, messageId: opts.messageId ?? null,
  });
  await db.update(schema.presentations).set({ document: doc, designSnapshot: tokens, title: doc.title, revision: next, updatedAt: new Date(), ...(opts.designVersion !== undefined ? { designVersion: opts.designVersion } : {}) })
    .where(and(eq(schema.presentations.id, p.id), eq(schema.presentations.userId, p.userId)));
  return next;
}

export async function moveToRevision(db: Db, p: { id: string; userId: string }, revision: number) {
  const [r] = await db.select().from(schema.presentationRevisions)
    .where(and(eq(schema.presentationRevisions.presentationId, p.id), eq(schema.presentationRevisions.userId, p.userId), eq(schema.presentationRevisions.revision, revision))).limit(1);
  if (!r) return null;
  const doc = r.document as PresentationDocument;
  await db.update(schema.presentations).set({ document: doc, designSnapshot: r.designSnapshot, designVersion: r.designVersion, title: doc.title, revision, updatedAt: new Date() })
    .where(and(eq(schema.presentations.id, p.id), eq(schema.presentations.userId, p.userId)));
  return r;
}

export async function revisionBounds(db: Db, presentationId: string) {
  const [row] = await db.select({ min: sql<number>`coalesce(min(${schema.presentationRevisions.revision}),0)::int`, max: sql<number>`coalesce(max(${schema.presentationRevisions.revision}),0)::int` })
    .from(schema.presentationRevisions).where(eq(schema.presentationRevisions.presentationId, presentationId));
  return row ?? { min: 0, max: 0 };
}

export async function nextSeq(db: Db, presentationId: string) {
  const [row] = await db.select({ seq: schema.presentationMessages.seq }).from(schema.presentationMessages)
    .where(eq(schema.presentationMessages.presentationId, presentationId)).orderBy(desc(schema.presentationMessages.seq)).limit(1);
  return (row?.seq ?? 0) + 1;
}

/** Name part of a public URL: lowercase ascii words joined by dashes. */
export function slugBase(s: string) {
  return s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 48).replace(/-$/, "") || "deck";
}

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"; // no 0/o/1/l
/** Random, unguessable, never changes: the stable half of /p/{slug}-{shortid}. */
export function newShortId(len = 10) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return [...bytes].map((b) => ALPHABET[b % 32]).join("");
}

export const makeSlug = (name: string, shortId: string) => `${slugBase(name)}-${shortId}`;

/** @deprecated kept for older call sites: a slug with a fresh short id. */
export function slugify(s: string) {
  return makeSlug(s, newShortId());
}
