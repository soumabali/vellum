import { MAX_MESSAGE_CHARS, messageLengthError } from "../../shared/chatLimits";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { and, asc, desc, eq, isNull, isNotNull, lt } from "drizzle-orm";
import type { AppEnv } from "../env";
import { schema } from "../db";
import { DocumentSchema, SCHEMA_VERSION, emptyDocument, migrateDocument } from "../../shared/document";
import { PatchError, buildValidSlide, formatIssues } from "../../shared/patch";
import { normalizeTokens, DESIGN_PRESETS } from "../../shared/tokens";
import { demoDocument } from "../../shared/demo";
import { renderPresentation } from "../services/render";
import { commitRevision, getOwned, makeSlug, moveToRevision, newShortId, revisionBounds, slugBase } from "../services/presentations";
import { hashPassword } from "../lib/crypto";
import { rateLimit, signedContentUrl } from "../lib/security";
import { deleteUploadObjects, duplicateUpload, htmlToOutline, UploadError } from "../services/uploads";
import { ExportError, PRINT_CSP, exportUploadedHtml, inlineDeckHtml, withPrintScript } from "../services/export";
import { AiNotConfigured, maybeSummarize, runChat } from "../ai/run";
import { AiError } from "../ai/adapter";
import { createDb } from "../db";
import { visibleTo } from "./designSystems";
import { deckDesign } from "../services/deckDesign";
import { checkDeck } from "../../shared/designUsage";

export const presentations = new Hono<AppEnv>();
/** Snapshots are keyed by deck id so renames never move objects. Older decks keep their stored publishedKey. */
const snapshotKey = (id: string) => `public/${id}.html`;
export const TRASH_DAYS = 30;

/** Hard delete: rows cascade; R2 snapshot and uploaded content are removed. Archive copies stay. */
export async function purgePresentation(env: AppEnv["Bindings"], db: AppEnv["Variables"]["db"], p: typeof schema.presentations.$inferSelect) {
  if (p.publishedKey) await env.BUCKET.delete(p.publishedKey);
  await db.delete(schema.presentations).where(eq(schema.presentations.id, p.id));
  if (p.uploadId) {
    const [u] = await db.select().from(schema.uploads).where(eq(schema.uploads.id, p.uploadId)).limit(1);
    const stillUsed = await db.select({ id: schema.presentations.id }).from(schema.presentations).where(eq(schema.presentations.uploadId, p.uploadId)).limit(1);
    const ingests = await db.select({ id: schema.designIngests.id }).from(schema.designIngests).where(eq(schema.designIngests.uploadId, p.uploadId)).limit(1);
    if (u && !stillUsed.length && !ingests.length) await deleteUploadObjects(env, db, u);
  }
}

presentations.get("/", async (c) => {
  const { db, user } = c.var;
  // Lazy purge: trashed more than 30 days ago means gone for good.
  const expired = await db.select().from(schema.presentations).where(and(eq(schema.presentations.userId, user.id), lt(schema.presentations.deletedAt, new Date(Date.now() - TRASH_DAYS * 864e5))));
  for (const p of expired) await purgePresentation(c.env, db, p);
  const trash = c.req.query("trash") === "1";
  const rows = await db.select({
    id: schema.presentations.id, title: schema.presentations.title, slug: schema.presentations.slug, status: schema.presentations.status,
    updatedAt: schema.presentations.updatedAt, designSystemId: schema.presentations.designSystemId, document: schema.presentations.document, designSnapshot: schema.presentations.designSnapshot,
    sourceKind: schema.presentations.sourceKind, deletedAt: schema.presentations.deletedAt,
  }).from(schema.presentations).where(and(eq(schema.presentations.userId, user.id), trash ? isNotNull(schema.presentations.deletedAt) : isNull(schema.presentations.deletedAt)))
    .orderBy(desc(trash ? schema.presentations.deletedAt : schema.presentations.updatedAt));
  return c.json({ presentations: rows.map(({ document, designSnapshot, deletedAt, ...r }) => ({
    ...r, status: deletedAt ? "deleted" : r.status, deletedAt,
    purgeAt: deletedAt ? new Date(deletedAt.getTime() + TRASH_DAYS * 864e5) : null,
    slideCount: (document as { slides?: unknown[] }).slides?.length ?? 0, colors: normalizeTokens(designSnapshot).colors,
  })) });
});

const Create = z.object({ title: z.string().trim().min(1).max(200), designSystemId: z.string().uuid() });
presentations.post("/", async (c) => {
  const body = Create.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "Pick a design system and enter a title." }, 400);
  const { db, user } = c.var;
  const [ds] = await db.select().from(schema.designSystems).where(and(eq(schema.designSystems.id, body.data.designSystemId), visibleTo(user.id))).limit(1);
  if (!ds) return c.json({ error: "Design system not found" }, 404);
  const tokens = normalizeTokens(ds.tokens); // snapshot: later edits to the system never change this deck
  const doc = emptyDocument(body.data.title);
  const shortId = newShortId();
  const [p] = await db.insert(schema.presentations).values({ userId: user.id, designSystemId: ds.id, designSnapshot: tokens, designVersion: ds.activeVersion, title: doc.title, slug: makeSlug(doc.title, shortId), shortId, document: doc, revision: 0 }).returning();
  await commitRevision(db, p, doc, tokens, "create", { label: `Created from "${ds.name}"` });
  return c.json({ presentation: { ...p, revision: 1 } });
});

/** Stored documents may predate the current schema version; the client always sees the current one. */
function upgraded(doc: unknown) {
  try { return migrateDocument(doc); } catch { return doc; }
}

async function full(c: { var: AppEnv["Variables"]; env: AppEnv["Bindings"] }, id: string) {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, id, { includeDeleted: true });
  if (!p) return null;
  const [messages, files, bounds] = await Promise.all([
    db.select({ id: schema.presentationMessages.id, seq: schema.presentationMessages.seq, role: schema.presentationMessages.role, content: schema.presentationMessages.content, meta: schema.presentationMessages.meta, createdAt: schema.presentationMessages.createdAt })
      .from(schema.presentationMessages).where(and(eq(schema.presentationMessages.presentationId, p.id), eq(schema.presentationMessages.userId, user.id))).orderBy(asc(schema.presentationMessages.seq)),
    db.select({ id: schema.presentationFiles.id, name: schema.presentationFiles.name, mime: schema.presentationFiles.mime, size: schema.presentationFiles.size, charCount: schema.presentationFiles.charCount })
      .from(schema.presentationFiles).where(and(eq(schema.presentationFiles.presentationId, p.id), eq(schema.presentationFiles.userId, user.id))),
    revisionBounds(db, p.id),
  ]);
  const { chatSummary, passwordHash, ...rest } = p;
  const contentUrl = p.sourceKind === "html" && p.uploadId ? await signedContentUrl(c.env, p.uploadId) : null;
  const doc = upgraded(p.document);
  const tokens = normalizeTokens(p.designSnapshot);
  const { rules: _rules, ...design } = await deckDesign(db, p);
  let consistency = null;
  try { if (p.sourceKind !== "html") consistency = checkDeck(doc as ReturnType<typeof migrateDocument>, tokens); } catch { consistency = null; }
  const presentation = {
    ...rest, status: p.deletedAt ? "deleted" : p.status, document: doc, designSnapshot: tokens, hasSummary: !!chatSummary, design, consistency,
    hasPassword: !!passwordHash, publicPath: `/p/${p.slug}`, slugName: p.shortId && p.slug.endsWith(`-${p.shortId}`) ? p.slug.slice(0, -p.shortId.length - 1) : p.slug, contentUrl,
  };
  return { presentation, messages: messages.filter((m) => m.role === "user" || m.role === "assistant"), files, revisions: { current: p.revision, ...bounds } };
}

presentations.get("/:id", async (c) => {
  const data = await full(c, c.req.param("id"));
  return data ? c.json(data) : c.json({ error: "Not found" }, 404);
});

presentations.get("/:id/preview", async (c) => {
  const p = await getOwned(c.var.db, c.var.user.id, c.req.param("id"));
  if (!p) return c.text("Not found", 404);
  const start = Number(c.req.query("start") ?? 0) || 0;
  return c.html(await renderPresentation(c.var.db, p.document, p.designSnapshot, "preview", start));
});

/** Duplicate: a new draft with "(copy)" in the title, a fresh link and no password. Revisions restart from the current content; chat history is not copied. */
presentations.post("/:id/duplicate", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const rl = await rateLimit(db, `dup:${user.id}`, 30, 3600);
  if (!rl.ok) return c.json({ error: "You're duplicating too quickly. Try again in a few minutes.", code: "rate_limited" }, 429);
  const title = `${p.title.replace(/\s*\(copy\)$/, "").slice(0, 192)} (copy)`;
  const doc = { ...migrateDocument(p.document), title };
  const tokens = normalizeTokens(p.designSnapshot);
  let uploadId: string | null = null;
  if (p.sourceKind === "html") {
    const [u] = p.uploadId ? await db.select().from(schema.uploads).where(and(eq(schema.uploads.id, p.uploadId), eq(schema.uploads.userId, user.id))).limit(1) : [];
    if (!u) return c.json({ error: "The original upload is missing, so this deck can't be duplicated." }, 404);
    try { uploadId = (await duplicateUpload(c.env, db, user.id, u)).id; }
    catch (e) { if (e instanceof UploadError) return c.json({ error: e.message }, 409); throw e; }
  }
  const shortId = newShortId();
  const sourceDesign = await deckDesign(db, p);
  const [copy] = await db.insert(schema.presentations).values({
    userId: user.id, designSystemId: p.designSystemId, designSnapshot: tokens, designVersion: sourceDesign.version, title, slug: makeSlug(title, shortId), shortId, description: p.description,
    document: doc, revision: 0, sourceKind: p.sourceKind, uploadId, status: "draft", passwordHash: null, passwordVersion: 0,
  }).returning();
  await commitRevision(db, copy, doc, tokens, "create", { label: `Duplicated from "${p.title}"` });
  return c.json(await full(c, copy.id));
});

// ---- export (owner only; no AI tokens or account data are ever part of an export) ----
const fileName = (title: string) => `${slugBase(title)}.html`;
async function exportBase(c: Context<AppEnv>) {
  const { db, user } = c.var;
  if (c.var.impersonator) throw new ExportError("Export isn't available while viewing as another user.", 403);
  const p = await getOwned(db, user.id, c.req.param("id") ?? "");
  if (!p) throw new ExportError("Not found", 404);
  return p;
}
async function selfContainedHtml(c: Context<AppEnv>, p: Pres) {
  if (p.sourceKind === "html") {
    const [u] = p.uploadId ? await c.var.db.select().from(schema.uploads).where(and(eq(schema.uploads.id, p.uploadId), eq(schema.uploads.userId, p.userId))).limit(1) : [];
    if (!u) throw new ExportError("The original upload is missing.", 404);
    return exportUploadedHtml(c.env, u);
  }
  const doc = migrateDocument(p.document);
  if (!doc.slides.length) throw new ExportError("Add at least one slide before exporting.");
  return inlineDeckHtml(c.env, await renderPresentation(c.var.db, doc, p.designSnapshot, "publish"), new URL(c.req.url).origin);
}
const exportErr = (c: Context<AppEnv>, e: unknown) => {
  if (e instanceof ExportError) return c.json({ error: e.message }, e.status as 400);
  throw e;
};
presentations.get("/:id/export/html", async (c) => {
  try {
    const p = await exportBase(c);
    const html = await selfContainedHtml(c, p);
    return new Response(html, { headers: {
      "content-type": "text/html; charset=utf-8", "content-disposition": `attachment; filename="${fileName(p.title)}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff",
    } });
  } catch (e) { return exportErr(c, e); }
});
/** "Export PDF" opens this print view: the deck's print stylesheet prints one 16:9 slide per page and the browser's print dialog opens. */
presentations.get("/:id/export/pdf", async (c) => {
  try {
    const p = await exportBase(c);
    if (p.sourceKind === "html") throw new ExportError("PDF export is for Vellum slides. For an uploaded HTML deck, open Present and print from the browser, or convert it first.");
    const html = withPrintScript(await selfContainedHtml(c, p));
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "content-security-policy": PRINT_CSP, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } });
  } catch (e) { return exportErr(c, e); }
});

// `slug` is the name part only; the short id is always appended: /p/{name}-{shortid}.
const Patch = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  slug: z.string().trim().min(1).max(80).optional(), // normalized with slugBase()
  description: z.string().trim().max(300).optional(),
});
presentations.patch("/:id", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const body = Patch.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "Link name: up to 48 lowercase letters, numbers and dashes." }, 400);
  if (body.data.slug !== undefined) {
    let shortId = p.shortId;
    if (!shortId) shortId = newShortId();
    const next = makeSlug(slugBase(body.data.slug), shortId);
    if (next !== p.slug) {
      const taken = await db.select({ id: schema.presentations.id }).from(schema.presentations).where(eq(schema.presentations.slug, next)).limit(1);
      if (taken.length) return c.json({ error: "That link is taken." }, 409);
      // The old link keeps working: 301 to the new one.
      await db.delete(schema.slugRedirects).where(eq(schema.slugRedirects.slug, next));
      await db.insert(schema.slugRedirects).values({ slug: p.slug, presentationId: p.id }).onConflictDoUpdate({ target: schema.slugRedirects.slug, set: { presentationId: p.id, createdAt: new Date() } });
      await db.update(schema.presentations).set({ slug: next, shortId }).where(eq(schema.presentations.id, p.id));
    }
  }
  if (body.data.description !== undefined && body.data.description !== p.description) {
    await db.update(schema.presentations).set({ description: body.data.description }).where(eq(schema.presentations.id, p.id));
  }
  if (body.data.title && body.data.title !== p.title) {
    const doc = { ...migrateDocument(p.document), title: body.data.title };
    await commitRevision(db, p, doc, normalizeTokens(p.designSnapshot), "manual", { label: "Renamed" });
  }
  return c.json(await full(c, p.id));
});

/** Soft delete: moves to Trash for 30 days. The public link goes down immediately; restore brings it back as a draft. */
presentations.delete("/:id", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"), { includeDeleted: true });
  if (!p) return c.json({ error: "Not found" }, 404);
  if (c.req.query("permanent") === "1") {
    if (!p.deletedAt) return c.json({ error: "Move it to Trash first." }, 409);
    await purgePresentation(c.env, db, p);
    return c.json({ ok: true, purged: true });
  }
  if (p.publishedKey) await c.env.BUCKET.delete(p.publishedKey);
  await db.update(schema.presentations).set({ deletedAt: new Date(), status: "draft", publishedKey: null }).where(eq(schema.presentations.id, p.id));
  return c.json({ ok: true, purgeAt: new Date(Date.now() + TRASH_DAYS * 864e5) });
});

presentations.post("/:id/restore", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"), { includeDeleted: true });
  if (!p || !p.deletedAt) return c.json({ error: "Not in Trash" }, 404);
  await db.update(schema.presentations).set({ deletedAt: null, updatedAt: new Date() }).where(eq(schema.presentations.id, p.id));
  return c.json(await full(c, p.id));
});

// ---- chat ----
const Chat = z.object({ text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS), activeSlideIds: z.array(z.string().max(40)).max(20).optional(), images: z.array(z.string().max(4_000_000)).max(2).optional(), fixConsistency: z.boolean().optional() });
presentations.post("/:id/chat", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const raw = await c.req.json().catch(() => ({}));
  const text = typeof (raw as { text?: unknown }).text === "string" ? (raw as { text: string }).text.trim() : "";
  const lengthErr = messageLengthError(text);
  if (lengthErr) return c.json({ error: lengthErr }, 400);
  const body = Chat.safeParse({ ...(raw as object), text });
  if (!body.success) return c.json({ error: "Invalid request" }, 400);
  const images = (body.data.images ?? []).filter((u) => /^data:image\/(png|jpeg|webp);base64,/.test(u));
  try {
    const r = await runChat(db, c.env, user, p, { text: body.data.text, activeSlideIds: body.data.activeSlideIds, imageDataUrls: images, fixConsistency: body.data.fixConsistency });
    // Background: fold older turns into the running summary. Uses its own connection because the
    // request's connection is closed as soon as the response is sent.
    const env = c.env;
    c.executionCtx.waitUntil((async () => {
      const bg = createDb(env);
      try { await maybeSummarize(bg.db, env, user.id, p.id); }
      catch (e) { console.error("summarize failed", (e as Error).message); }
      finally { await bg.client.end({ timeout: 5 }).catch(() => {}); }
    })());
    return c.json({ reply: r.reply, changed: r.changed, revision: r.revision, opCount: r.ops.length, usage: r.usage, focusIds: r.focusIds, estimatedTokens: r.estimatedTokens, repairs: r.repairs, retries: r.retries, fallbacks: r.fallbacks, ...(await full(c, p.id)) });
  } catch (e) {
    if (e instanceof AiNotConfigured) return c.json({ error: e.message, code: "ai_not_configured" }, 400);
    if (e instanceof AiError) return c.json({ error: e.message, ...(await full(c, p.id)) }, e.status as 422);
    throw e;
  }
});

/**
 * "Convert to Vellum format": the uploaded HTML's text (per section) becomes an attached file and the
 * user's own AI provider rebuilds it as native slides. The original upload stays stored as-is.
 */
presentations.post("/:id/convert", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  if (p.sourceKind !== "html" || !p.uploadId) return c.json({ error: "Only uploaded HTML decks can be converted." }, 400);
  const [u] = await db.select().from(schema.uploads).where(and(eq(schema.uploads.id, p.uploadId), eq(schema.uploads.userId, user.id))).limit(1);
  const obj = u ? await c.env.BUCKET.get(u.originalKey) : null;
  if (!u || !obj) return c.json({ error: "The original upload is missing." }, 404);
  const outline = htmlToOutline(await obj.text());
  if (!outline.trim()) return c.json({ error: "No text found in the uploaded HTML." }, 400);
  const key = `files/${user.id}/${p.id}/${crypto.randomUUID()}`;
  await c.env.BUCKET.put(key, outline, { httpMetadata: { contentType: "text/plain; charset=utf-8" } });
  await db.insert(schema.presentationFiles).values({ userId: user.id, presentationId: p.id, name: `${u.name} (text).txt`, mime: "text/plain", size: outline.length, r2Key: key, extractedText: outline, charCount: outline.length });
  try {
    const r = await runChat(db, c.env, user, p, { text: "Convert the attached uploaded HTML deck into Vellum slides. Keep every slide's content and order, choose fitting layouts and visuals, and use the design system. Do not invent facts." });
    if (!r.changed) return c.json({ error: "The model did not produce slides. Try again.", ...(await full(c, p.id)) }, 422);
    // Native from now on; the original upload remains attached for reference.
    // A shared HTML deck goes back to draft: the owner reviews the converted slides and publishes again.
    await db.update(schema.presentations).set({ sourceKind: "vellum", status: "draft", publishedKey: null }).where(eq(schema.presentations.id, p.id));
    return c.json({ reply: r.reply, ...(await full(c, p.id)) });
  } catch (e) {
    if (e instanceof AiNotConfigured) return c.json({ error: e.message, code: "ai_not_configured" }, 400);
    if (e instanceof AiError) return c.json({ error: e.message, ...(await full(c, p.id)) }, e.status as 422);
    throw e;
  }
});

// ---- design system: consistency report and "apply latest version" ----
/** Deterministic deck consistency report (no AI), measured against the deck's design-system limits and presets. */
presentations.get("/:id/consistency", async (c) => {
  const p = await getOwned(c.var.db, c.var.user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  if (p.sourceKind === "html") return c.json({ error: "Uploaded HTML decks are not checked. Convert the deck first." }, 400);
  return c.json({ consistency: checkDeck(migrateDocument(p.document), normalizeTokens(p.designSnapshot)) });
});

/**
 * Owner only: re-snapshot the deck's design tokens from its design system's ACTIVE version (and follow that version's
 * rules). Slide content is untouched. One revision, so Undo restores the previous snapshot and version.
 */
presentations.post("/:id/apply-design", async (c) => {
  const { db, user } = c.var;
  if (c.var.impersonator) return c.json({ error: "Not available while viewing as another user." }, 403);
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  if (!p.designSystemId) return c.json({ error: "This deck is not linked to a design system." }, 400);
  const [ds] = await db.select().from(schema.designSystems).where(and(eq(schema.designSystems.id, p.designSystemId), visibleTo(user.id))).limit(1);
  if (!ds) return c.json({ error: "The design system is no longer available." }, 404);
  const before = await deckDesign(db, p);
  if (!before.inferred && before.version === ds.activeVersion) return c.json({ error: `This deck already uses v${ds.activeVersion}.` }, 409);
  const tokens = normalizeTokens(ds.tokens);
  const revision = await commitRevision(db, p, migrateDocument(p.document), tokens, "manual", { label: `Applied design system "${ds.name}" v${ds.activeVersion}`, designVersion: ds.activeVersion });
  return c.json({ applied: { version: ds.activeVersion, previousVersion: before.version, revision, previousRevision: p.revision }, ...(await full(c, p.id)) });
});

// ---- revisions: undo / redo / restore / checkpoint ----
async function move(c: Context<AppEnv>, delta: number) {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id")!);
  if (!p) return c.json({ error: "Not found" }, 404);
  const r = await moveToRevision(db, p, p.revision + delta);
  if (!r) return c.json({ error: delta < 0 ? "Nothing to undo." : "Nothing to redo." }, 409);
  return c.json(await full(c, p.id));
}
presentations.post("/:id/undo", (c) => move(c, -1));
presentations.post("/:id/redo", (c) => move(c, 1));

presentations.get("/:id/revisions", async (c) => {
  const p = await getOwned(c.var.db, c.var.user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const rows = await c.var.db.select({ revision: schema.presentationRevisions.revision, source: schema.presentationRevisions.source, label: schema.presentationRevisions.label, createdAt: schema.presentationRevisions.createdAt })
    .from(schema.presentationRevisions).where(and(eq(schema.presentationRevisions.presentationId, p.id), eq(schema.presentationRevisions.userId, c.var.user.id))).orderBy(desc(schema.presentationRevisions.revision));
  return c.json({ current: p.revision, revisions: rows });
});

presentations.post("/:id/revisions/:rev/restore", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const [r] = await db.select().from(schema.presentationRevisions).where(and(eq(schema.presentationRevisions.presentationId, p.id), eq(schema.presentationRevisions.revision, Number(c.req.param("rev"))))).limit(1);
  if (!r) return c.json({ error: "Revision not found" }, 404);
  await commitRevision(db, p, migrateDocument(r.document), normalizeTokens(r.designSnapshot), "restore", { label: `Restored revision ${r.revision}`, designVersion: r.designVersion });
  return c.json(await full(c, p.id));
});

/** "Save": a named checkpoint of the current state (every AI change is already persisted). */
presentations.post("/:id/save", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const { label } = (await c.req.json().catch(() => ({}))) as { label?: string };
  await commitRevision(db, p, migrateDocument(p.document), normalizeTokens(p.designSnapshot), "manual", { label: (label || "Saved checkpoint").slice(0, 120) });
  return c.json(await full(c, p.id));
});

/** Manual JSON edit (validated); also used by the "Insert sample deck" no-API-key path. */
presentations.put("/:id/document", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const body = (await c.req.json().catch(() => ({}))) as { document?: unknown };
  // v1 documents are accepted and upgraded; slides go through the same repair + validation + fit as AI patches
  const raw = (body.document ?? {}) as { slides?: unknown[] };
  const tokens = normalizeTokens(p.designSnapshot);
  const notes: string[] = [];
  let doc: ReturnType<typeof DocumentSchema.parse>;
  try {
    const slides = Array.isArray(raw.slides) ? raw.slides.map((s, i) => buildValidSlide(s, `slides.${i}`, tokens, notes)) : raw.slides;
    const parsed = DocumentSchema.safeParse({ ...raw, slides, schema_version: SCHEMA_VERSION });
    if (!parsed.success) return c.json({ error: formatIssues(parsed.error.issues as never) }, 400);
    doc = parsed.data;
  } catch (e) {
    if (e instanceof PatchError) return c.json({ error: e.message }, 400);
    throw e;
  }
  await commitRevision(db, p, doc, tokens, "manual", { label: "Edited JSON" });
  return c.json(await full(c, p.id));
});

presentations.post("/:id/sample", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const doc = { ...demoDocument(), title: p.title };
  await commitRevision(db, p, doc, normalizeTokens(p.designSnapshot), "manual", { label: "Inserted sample deck" });
  return c.json(await full(c, p.id));
});

// ---- sharing status: draft | public | password (deleted = Trash, above) ----
type Pres = typeof schema.presentations.$inferSelect;
/** Vellum decks publish a static snapshot (visitors never touch the AI); uploaded HTML is served from the content origin. */
async function snapshot(c: Context<AppEnv>, p: Pres): Promise<{ error: string } | { key: string | null }> {
  if (p.sourceKind === "html") return { key: null };
  const doc = migrateDocument(p.document);
  if (!doc.slides.length) return { error: "Add at least one slide before publishing." };
  const html = await renderPresentation(c.var.db, doc, p.designSnapshot, "publish");
  const meta = { contentType: "text/html; charset=utf-8" };
  const custom = { presentationId: p.id, revision: String(p.revision), userId: p.userId };
  const key = snapshotKey(p.id);
  await c.env.BUCKET.put(key, html, { httpMetadata: meta, customMetadata: custom });
  if (p.publishedKey && p.publishedKey !== key) await c.env.BUCKET.delete(p.publishedKey); // legacy public/{slug}.html
  await c.env.BUCKET.put(`archive/${p.userId}/${p.id}/r${p.revision}.html`, html, { httpMetadata: meta, customMetadata: custom });
  return { key };
}

const Status = z.object({ status: z.enum(["draft", "public", "password"]), password: z.string().min(4, "Use at least 4 characters").max(200).optional() });
async function setStatus(c: Context<AppEnv>, p: Pres, status: "draft" | "public" | "password", password?: string) {
  const { db } = c.var;
  if (status === "draft") {
    if (p.publishedKey) await c.env.BUCKET.delete(p.publishedKey);
    await db.update(schema.presentations).set({ status: "draft", publishedKey: null }).where(eq(schema.presentations.id, p.id));
    return null;
  }
  if (status === "password" && !password && !p.passwordHash) return "Set a password for this deck.";
  const snap = await snapshot(c, p);
  if ("error" in snap) return snap.error;
  const set: Partial<typeof schema.presentations.$inferInsert> = { status, publishedKey: snap.key, publishedRevision: p.revision, publishedAt: new Date() };
  // A new password bumps the version, which invalidates every unlock cookie issued before.
  if (status === "password" && password) Object.assign(set, { passwordHash: await hashPassword(password), passwordVersion: p.passwordVersion + 1 });
  await db.update(schema.presentations).set(set).where(eq(schema.presentations.id, p.id));
  return null;
}

presentations.post("/:id/status", async (c) => {
  const p = await getOwned(c.var.db, c.var.user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const body = Status.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: body.error.issues[0].message }, 400);
  const err = await setStatus(c, p, body.data.status, body.data.password);
  if (err) return c.json({ error: err }, 400);
  return c.json({ url: `/p/${p.slug}`, ...(await full(c, p.id)) });
});

/** Re-publish the current revision (keeps password protection if set). */
presentations.post("/:id/publish", async (c) => {
  const p = await getOwned(c.var.db, c.var.user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const err = await setStatus(c, p, p.status === "password" ? "password" : "public");
  if (err) return c.json({ error: err }, 400);
  return c.json({ url: `/p/${p.slug}`, ...(await full(c, p.id)) });
});

presentations.post("/:id/unpublish", async (c) => {
  const p = await getOwned(c.var.db, c.var.user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  await setStatus(c, p, "draft");
  return c.json(await full(c, p.id));
});

// ---- files (context attachments) ----
const TEXT_TYPES = /^(text\/|application\/(json|xml|x-yaml|csv))/;
presentations.post("/:id/files", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return c.json({ error: "No file" }, 400);
  if (file.size > 5_000_000) return c.json({ error: "Max 5 MB per file." }, 400);
  const mime = file.type || (/\.(md|txt|csv)$/i.test(file.name) ? "text/plain" : "application/octet-stream");
  const isText = TEXT_TYPES.test(mime) || /\.(md|txt|csv|json|ya?ml)$/i.test(file.name);
  if (!isText) return c.json({ error: "For now attach text files (.txt, .md, .csv, .json). PDF/DOCX extraction is planned." }, 400);
  const buf = await file.arrayBuffer();
  const key = `files/${user.id}/${p.id}/${crypto.randomUUID()}`;
  await c.env.BUCKET.put(key, buf, { httpMetadata: { contentType: mime } });
  const text = new TextDecoder().decode(buf).replace(/\r\n/g, "\n").slice(0, 2_000_000); // extracted once, then sliced by the model on demand
  const [row] = await db.insert(schema.presentationFiles).values({ userId: user.id, presentationId: p.id, name: file.name.slice(0, 200), mime, size: file.size, r2Key: key, extractedText: text, charCount: text.length })
    .returning({ id: schema.presentationFiles.id, name: schema.presentationFiles.name, mime: schema.presentationFiles.mime, size: schema.presentationFiles.size, charCount: schema.presentationFiles.charCount });
  return c.json({ file: row });
});

presentations.delete("/:id/files/:fileId", async (c) => {
  const { db, user } = c.var;
  if (!/^[0-9a-f-]{36}$/i.test(c.req.param("fileId"))) return c.json({ error: "Not found" }, 404);
  const [f] = await db.select().from(schema.presentationFiles).where(and(eq(schema.presentationFiles.id, c.req.param("fileId")), eq(schema.presentationFiles.userId, user.id))).limit(1);
  if (!f) return c.json({ error: "Not found" }, 404);
  await c.env.BUCKET.delete(f.r2Key);
  await db.delete(schema.presentationFiles).where(eq(schema.presentationFiles.id, f.id));
  return c.json({ ok: true });
});

export { DESIGN_PRESETS };
