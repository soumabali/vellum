import { Hono, type Context } from "hono";
import { z } from "zod";
import { and, asc, desc, eq } from "drizzle-orm";
import type { AppEnv } from "../env";
import { schema } from "../db";
import { DocumentSchema, SCHEMA_VERSION, emptyDocument, migrateDocument } from "../../shared/document";
import { PatchError, buildValidSlide, formatIssues } from "../../shared/patch";
import { normalizeTokens, DESIGN_PRESETS } from "../../shared/tokens";
import { demoDocument } from "../../shared/demo";
import { renderPresentation } from "../services/render";
import { commitRevision, getOwned, moveToRevision, revisionBounds, slugify } from "../services/presentations";
import { AiNotConfigured, maybeSummarize, runChat } from "../ai/run";
import { AiError } from "../ai/adapter";
import { createDb } from "../db";

export const presentations = new Hono<AppEnv>();
const publicKey = (slug: string) => `public/${slug}.html`;

presentations.get("/", async (c) => {
  const rows = await c.var.db.select({
    id: schema.presentations.id, title: schema.presentations.title, slug: schema.presentations.slug, status: schema.presentations.status,
    updatedAt: schema.presentations.updatedAt, designSystemId: schema.presentations.designSystemId, document: schema.presentations.document, designSnapshot: schema.presentations.designSnapshot,
  }).from(schema.presentations).where(eq(schema.presentations.userId, c.var.user.id)).orderBy(desc(schema.presentations.updatedAt));
  return c.json({ presentations: rows.map(({ document, designSnapshot, ...r }) => ({ ...r, slideCount: (document as { slides?: unknown[] }).slides?.length ?? 0, colors: normalizeTokens(designSnapshot).colors })) });
});

const Create = z.object({ title: z.string().trim().min(1).max(200), designSystemId: z.string().uuid() });
presentations.post("/", async (c) => {
  const body = Create.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "Pick a design system and enter a title." }, 400);
  const { db, user } = c.var;
  const [ds] = await db.select().from(schema.designSystems).where(and(eq(schema.designSystems.id, body.data.designSystemId), eq(schema.designSystems.userId, user.id))).limit(1);
  if (!ds) return c.json({ error: "Design system not found" }, 404);
  const tokens = normalizeTokens(ds.tokens); // snapshot: later edits to the system never change this deck
  const doc = emptyDocument(body.data.title);
  const [p] = await db.insert(schema.presentations).values({ userId: user.id, designSystemId: ds.id, designSnapshot: tokens, title: doc.title, slug: slugify(doc.title), document: doc, revision: 0 }).returning();
  await commitRevision(db, p, doc, tokens, "create", { label: `Created from "${ds.name}"` });
  return c.json({ presentation: { ...p, revision: 1 } });
});

/** Stored documents may predate the current schema version; the client always sees the current one. */
function upgraded(doc: unknown) {
  try { return migrateDocument(doc); } catch { return doc; }
}

async function full(c: { var: AppEnv["Variables"] }, id: string) {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, id);
  if (!p) return null;
  const [messages, files, bounds] = await Promise.all([
    db.select({ id: schema.presentationMessages.id, seq: schema.presentationMessages.seq, role: schema.presentationMessages.role, content: schema.presentationMessages.content, meta: schema.presentationMessages.meta, createdAt: schema.presentationMessages.createdAt })
      .from(schema.presentationMessages).where(and(eq(schema.presentationMessages.presentationId, p.id), eq(schema.presentationMessages.userId, user.id))).orderBy(asc(schema.presentationMessages.seq)),
    db.select({ id: schema.presentationFiles.id, name: schema.presentationFiles.name, mime: schema.presentationFiles.mime, size: schema.presentationFiles.size, charCount: schema.presentationFiles.charCount })
      .from(schema.presentationFiles).where(and(eq(schema.presentationFiles.presentationId, p.id), eq(schema.presentationFiles.userId, user.id))),
    revisionBounds(db, p.id),
  ]);
  const { chatSummary, ...rest } = p;
  return { presentation: { ...rest, document: upgraded(p.document), designSnapshot: normalizeTokens(p.designSnapshot), hasSummary: !!chatSummary }, messages: messages.filter((m) => m.role === "user" || m.role === "assistant"), files, revisions: { current: p.revision, ...bounds } };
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

const Patch = z.object({ title: z.string().trim().min(1).max(200).optional(), slug: z.string().regex(/^[a-z0-9][a-z0-9-]{2,62}$/).optional() });
presentations.patch("/:id", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const body = Patch.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "Slug: 3-63 lowercase letters, numbers and dashes." }, 400);
  if (body.data.slug && body.data.slug !== p.slug) {
    if (p.status === "public") return c.json({ error: "Unpublish before changing the link." }, 409);
    const taken = await db.select({ id: schema.presentations.id }).from(schema.presentations).where(eq(schema.presentations.slug, body.data.slug)).limit(1);
    if (taken.length) return c.json({ error: "That link is taken." }, 409);
    await db.update(schema.presentations).set({ slug: body.data.slug }).where(eq(schema.presentations.id, p.id));
  }
  if (body.data.title && body.data.title !== p.title) {
    const doc = { ...migrateDocument(p.document), title: body.data.title };
    await commitRevision(db, p, doc, normalizeTokens(p.designSnapshot), "manual", { label: "Renamed" });
  }
  return c.json(await full(c, p.id));
});

presentations.delete("/:id", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  // Explicit user action: take the public link down. Archived snapshots in R2 are kept (no cascade).
  if (p.status === "public") await c.env.BUCKET.delete(publicKey(p.slug));
  await db.delete(schema.presentations).where(and(eq(schema.presentations.id, p.id), eq(schema.presentations.userId, user.id)));
  return c.json({ ok: true });
});

// ---- chat ----
const Chat = z.object({ text: z.string().trim().min(1).max(8000), activeSlideIds: z.array(z.string().max(40)).max(20).optional(), images: z.array(z.string().max(4_000_000)).max(2).optional() });
presentations.post("/:id/chat", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const body = Chat.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "Message is empty or too long." }, 400);
  const images = (body.data.images ?? []).filter((u) => /^data:image\/(png|jpeg|webp);base64,/.test(u));
  try {
    const r = await runChat(db, c.env, user, p, { text: body.data.text, activeSlideIds: body.data.activeSlideIds, imageDataUrls: images });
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
  await commitRevision(db, p, migrateDocument(r.document), normalizeTokens(r.designSnapshot), "restore", { label: `Restored revision ${r.revision}` });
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

// ---- publish ----
presentations.post("/:id/publish", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  const doc = migrateDocument(p.document);
  if (!doc.slides.length) return c.json({ error: "Add at least one slide before publishing." }, 400);
  const html = await renderPresentation(db, doc, p.designSnapshot, "publish");
  const meta = { contentType: "text/html; charset=utf-8" };
  const custom = { presentationId: p.id, revision: String(p.revision), userId: user.id };
  // The public object is a static snapshot: visitors never touch the database or the AI provider.
  await c.env.BUCKET.put(publicKey(p.slug), html, { httpMetadata: meta, customMetadata: custom });
  const archiveKey = `archive/${user.id}/${p.id}/r${p.revision}.html`;
  await c.env.BUCKET.put(archiveKey, html, { httpMetadata: meta, customMetadata: custom });
  await db.update(schema.presentations).set({ status: "public", publishedKey: publicKey(p.slug), publishedRevision: p.revision, publishedAt: new Date() }).where(eq(schema.presentations.id, p.id));
  return c.json({ url: `/p/${p.slug}`, ...(await full(c, p.id)) });
});

presentations.post("/:id/unpublish", async (c) => {
  const { db, user } = c.var;
  const p = await getOwned(db, user.id, c.req.param("id"));
  if (!p) return c.json({ error: "Not found" }, 404);
  await c.env.BUCKET.delete(publicKey(p.slug));
  await db.update(schema.presentations).set({ status: "draft", publishedKey: null }).where(eq(schema.presentations.id, p.id));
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
