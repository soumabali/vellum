import { Hono } from "hono";
import { z } from "zod";
import { and, desc, eq, isNull, isNotNull, lt, or } from "drizzle-orm";
import type { AppEnv } from "../env";
import { schema } from "../db";
import { DESIGN_PRESETS, DesignTokensSchema, normalizeTokens } from "../../shared/tokens";
import { demoDocument } from "../../shared/demo";
import { renderPresentation } from "../services/render";
import { activateVersion, addVersion, discardDraft, listVersions, recordCreate, getVersion } from "../services/dsVersions";

export const designSystems = new Hono<AppEnv>();
export const TRASH_DAYS = 30;

const own = (userId: string, id: string) => and(eq(schema.designSystems.id, id), eq(schema.designSystems.userId, userId));
const live = isNull(schema.designSystems.deletedAt);
const ownLive = (userId: string, id: string) => and(own(userId, id), live);
const isUuid = (s: string) => /^[0-9a-f-]{36}$/i.test(s);
/** Own (not trashed) systems plus admin-promoted global ones (read-only for everyone but the owner). */
export const visibleTo = (userId: string) => and(live, or(eq(schema.designSystems.userId, userId), eq(schema.designSystems.visibility, "global")));

const view = (r: typeof schema.designSystems.$inferSelect, userId: string) => ({
  ...r, owned: r.userId === userId, ...(r.userId === userId ? {} : { templateSourceId: null, draftVersion: null }),
  purgeAt: r.deletedAt ? new Date(r.deletedAt.getTime() + TRASH_DAYS * 864e5) : null,
});

/** Hard delete: versions cascade; presentations keep their snapshot (design_system_id is set null). */
export async function purgeDesignSystem(db: AppEnv["Variables"]["db"], id: string) {
  await db.delete(schema.designSystems).where(eq(schema.designSystems.id, id));
}

designSystems.get("/", async (c) => {
  const { db, user } = c.var;
  const expired = await db.select().from(schema.designSystems).where(and(eq(schema.designSystems.userId, user.id), lt(schema.designSystems.deletedAt, new Date(Date.now() - TRASH_DAYS * 864e5))));
  for (const ds of expired) await purgeDesignSystem(db, ds.id);
  const trash = c.req.query("trash") === "1";
  const rows = await db.select().from(schema.designSystems)
    .where(trash ? and(eq(schema.designSystems.userId, user.id), isNotNull(schema.designSystems.deletedAt)) : visibleTo(user.id))
    .orderBy(desc(trash ? schema.designSystems.deletedAt : schema.designSystems.updatedAt));
  return c.json({ designSystems: rows.map((r) => view(r, user.id)) });
});

designSystems.get("/presets", (c) => c.json({ presets: DESIGN_PRESETS.map((p, i) => ({ index: i, ...p })) }));

const Create = z.object({ name: z.string().trim().min(1).max(80), description: z.string().max(300).optional(), presetIndex: z.number().int().min(0).optional(), tokens: z.unknown().optional() });
designSystems.post("/", async (c) => {
  const body = Create.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: body.error.issues[0].message }, 400);
  const preset = DESIGN_PRESETS[body.data.presetIndex ?? 0] ?? DESIGN_PRESETS[0];
  const tokens = body.data.tokens ? DesignTokensSchema.safeParse(body.data.tokens) : { success: true as const, data: preset.tokens };
  if (!tokens.success) return c.json({ error: "Invalid tokens" }, 400);
  const [row] = await c.var.db.insert(schema.designSystems).values({ userId: c.var.user.id, name: body.data.name, description: body.data.description ?? preset.description, tokens: tokens.data }).returning();
  await recordCreate(c.var.db, row, "create");
  return c.json({ designSystem: row });
});

designSystems.get("/:id", async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "Not found" }, 404);
  const [row] = await c.var.db.select().from(schema.designSystems).where(and(eq(schema.designSystems.id, id), visibleTo(c.var.user.id))).limit(1);
  if (!row) return c.json({ error: "Not found" }, 404);
  const assets = await c.var.db.select().from(schema.designSystemAssets).where(and(eq(schema.designSystemAssets.designSystemId, id), eq(schema.designSystemAssets.userId, row.userId)));
  const owned = row.userId === c.var.user.id;
  return c.json({ designSystem: { ...row, tokens: normalizeTokens(row.tokens), owned, ...(owned ? {} : { templateSourceId: null, draftVersion: null }) }, assets });
});

const Update = z.object({ name: z.string().trim().min(1).max(80).optional(), description: z.string().max(300).optional(), tokens: z.unknown().optional() });
designSystems.put("/:id", async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "Not found" }, 404);
  const body = Update.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: body.error.issues[0].message }, 400);
  const [cur] = await c.var.db.select().from(schema.designSystems).where(ownLive(c.var.user.id, id)).limit(1);
  if (!cur) return c.json({ error: "Not found" }, 404);
  let tokens = cur.tokens;
  if (body.data.tokens !== undefined) {
    const t = DesignTokensSchema.safeParse(body.data.tokens);
    if (!t.success) return c.json({ error: t.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }, 400);
    tokens = normalizeTokens(t.data); // drops empty usage/presets left by the editor

  }
  // Every save from the app is a new active version (history + restore); a pending MCP draft stays pending.
  const r = await addVersion(c.var.db, cur, { name: body.data.name || cur.name, description: body.data.description ?? cur.description, tokens, rules: cur.rules }, { source: "app", activate: true, createdBy: "Vellum app" });
  return c.json({ designSystem: r.designSystem });
});

const ownedRow = async (c: { var: AppEnv["Variables"] }, id: string) => {
  if (!isUuid(id)) return null;
  const [row] = await c.var.db.select().from(schema.designSystems).where(ownLive(c.var.user.id, id)).limit(1);
  return row ?? null;
};
designSystems.get("/:id/versions", async (c) => {
  const ds = await ownedRow(c, c.req.param("id"));
  if (!ds) return c.json({ error: "Not found" }, 404);
  const versions = await listVersions(c.var.db, ds);
  return c.json({ activeVersion: ds.activeVersion, draftVersion: ds.draftVersion, versions: versions.map((v) => ({ ...v, tokens: normalizeTokens(v.tokens) })) });
});
designSystems.post("/:id/versions/:v/activate", async (c) => {
  const ds = await ownedRow(c, c.req.param("id"));
  const v = Number(c.req.param("v"));
  if (!ds || !Number.isInteger(v)) return c.json({ error: "Not found" }, 404);
  const r = await activateVersion(c.var.db, ds, v);
  if (!r) return c.json({ error: "Version not found" }, 404);
  return c.json({ designSystem: r.designSystem, restored: r.restored });
});
designSystems.post("/:id/draft/discard", async (c) => {
  const ds = await ownedRow(c, c.req.param("id"));
  if (!ds) return c.json({ error: "Not found" }, 404);
  return c.json({ designSystem: await discardDraft(c.var.db, ds) });
});
designSystems.get("/:id/versions/:v", async (c) => {
  const ds = await ownedRow(c, c.req.param("id"));
  const v = Number(c.req.param("v"));
  if (!ds || !Number.isInteger(v)) return c.json({ error: "Not found" }, 404);
  const row = await getVersion(c.var.db, ds, v);
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json({ version: { ...row, tokens: normalizeTokens(row.tokens) } });
});

/** Soft delete: moves to Trash for 30 days. Existing presentations keep their snapshot and still render. */
designSystems.delete("/:id", async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "Not found" }, 404);
  const [ds] = await c.var.db.select().from(schema.designSystems).where(own(c.var.user.id, id)).limit(1);
  if (!ds) return c.json({ error: "Not found" }, 404);
  if (c.req.query("permanent") === "1") {
    if (!ds.deletedAt) return c.json({ error: "Move it to Trash first." }, 409);
    await purgeDesignSystem(c.var.db, ds.id);
    return c.json({ ok: true, purged: true });
  }
  if (!ds.deletedAt) await c.var.db.update(schema.designSystems).set({ deletedAt: new Date() }).where(eq(schema.designSystems.id, ds.id));
  return c.json({ ok: true, purgeAt: new Date((ds.deletedAt ?? new Date()).getTime() + TRASH_DAYS * 864e5) });
});

designSystems.post("/:id/restore", async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "Not found" }, 404);
  const [ds] = await c.var.db.select().from(schema.designSystems).where(own(c.var.user.id, id)).limit(1);
  if (!ds || !ds.deletedAt) return c.json({ error: "Not in Trash" }, 404);
  const [row] = await c.var.db.update(schema.designSystems).set({ deletedAt: null, updatedAt: new Date() }).where(eq(schema.designSystems.id, ds.id)).returning();
  return c.json({ designSystem: view(row!, c.var.user.id) });
});

/** Live preview of tokens on the sample deck (the editor posts unsaved tokens here). */
designSystems.post("/preview", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { tokens?: unknown; start?: number };
  const html = await renderPresentation(c.var.db, demoDocument("Sample"), body.tokens ?? DESIGN_PRESETS[0].tokens, "preview", body.start ?? 0);
  return c.html(html);
});

/** Logo / texture upload into R2 (served publicly from /media/<key> with an unguessable key). */
designSystems.post("/:id/assets", async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "Not found" }, 404);
  const [ds] = await c.var.db.select({ id: schema.designSystems.id }).from(schema.designSystems).where(ownLive(c.var.user.id, id)).limit(1);
  if (!ds) return c.json({ error: "Not found" }, 404);
  const form = await c.req.formData();
  const file = form.get("file");
  const kind = String(form.get("kind") ?? "logo_light");
  if (!(file instanceof File)) return c.json({ error: "No file" }, 400);
  if (!["logo_light", "logo_dark", "texture", "image"].includes(kind)) return c.json({ error: "Unknown asset kind" }, 400);
  if (!/^image\/(png|jpeg|webp|svg\+xml|gif)$/.test(file.type)) return c.json({ error: "Use PNG, JPG, WebP, GIF or SVG." }, 400);
  if (file.size > 2_000_000) return c.json({ error: "Max 2 MB." }, 400);
  const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg", "image/gif": "gif" }[file.type]!;
  const key = `media/${c.var.user.id}/${crypto.randomUUID()}.${ext}`;
  await c.env.BUCKET.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });
  const [row] = await c.var.db.insert(schema.designSystemAssets).values({ userId: c.var.user.id, designSystemId: id, kind, r2Key: key, mime: file.type, size: file.size, name: file.name.slice(0, 200) }).returning();
  return c.json({ asset: row, url: `/${key}` });
});
