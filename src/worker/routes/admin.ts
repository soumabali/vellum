import { Hono } from "hono";
import { z } from "zod";
import { and, count, desc, eq, ilike, like, or, sql, isNull } from "drizzle-orm";
import { recordCreate } from "../services/dsVersions";
import type { AppEnv } from "../env";
import { schema } from "../db";
import { hashPassword, randomToken } from "../lib/crypto";
import { audit, rateLimit } from "../lib/security";
import { createImpersonation, requireAdmin, IMPERSONATION_MINUTES } from "../middleware/auth";
import { publicUser } from "./auth";
import { accountAssetCounts, deleteUserAccount } from "../services/accounts";

export const admin = new Hono<AppEnv>();
admin.use("*", requireAdmin);

const isUuid = (s: string) => /^[0-9a-f-]{36}$/i.test(s);

admin.get("/users", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 100);
  const where = q ? or(ilike(schema.users.email, `%${q}%`), ilike(schema.users.name, `%${q}%`)) : undefined;
  const decks = c.var.db.select({ userId: schema.presentations.userId, n: count().as("decks_n") }).from(schema.presentations).where(isNull(schema.presentations.deletedAt)).groupBy(schema.presentations.userId).as("decks");
  const allDecks = c.var.db.select({ userId: schema.presentations.userId, n: count().as("all_decks_n") }).from(schema.presentations).groupBy(schema.presentations.userId).as("all_decks");
  const systems = c.var.db.select({ userId: schema.designSystems.userId, n: count().as("systems_n") }).from(schema.designSystems).groupBy(schema.designSystems.userId).as("systems");
  const rows = await c.var.db.select({
    id: schema.users.id, email: schema.users.email, name: schema.users.name, role: schema.users.role, isActive: schema.users.isActive,
    createdAt: schema.users.createdAt, lastLoginAt: schema.users.lastLoginAt, decks: sql<number>`coalesce(${decks.n}, 0)::int`,
    presentations: sql<number>`coalesce(${allDecks.n}, 0)::int`,
    designSystems: sql<number>`coalesce(${systems.n}, 0)::int`,
  }).from(schema.users).leftJoin(decks, eq(decks.userId, schema.users.id)).leftJoin(allDecks, eq(allDecks.userId, schema.users.id)).leftJoin(systems, eq(systems.userId, schema.users.id)).where(where).orderBy(desc(schema.users.createdAt)).limit(200);
  const [{ total }] = await c.var.db.select({ total: count() }).from(schema.users);
  return c.json({ users: rows, total });
});

async function target(c: { var: AppEnv["Variables"] }, id: string) {
  if (!isUuid(id)) return null;
  const [u] = await c.var.db.select().from(schema.users).where(eq(schema.users.id, id)).limit(1);
  return u ?? null;
}

const UserPatch = z.object({ isActive: z.boolean().optional(), role: z.enum(["user", "admin"]).optional() });
admin.patch("/users/:id", async (c) => {
  const u = await target(c, c.req.param("id"));
  if (!u) return c.json({ error: "User not found" }, 404);
  const body = UserPatch.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "Invalid change" }, 400);
  if (u.id === c.var.user.id) return c.json({ error: "You cannot change your own role or disable yourself." }, 400);
  const set: Partial<typeof schema.users.$inferInsert> = { updatedAt: new Date() };
  if (body.data.isActive !== undefined && body.data.isActive !== u.isActive) {
    set.isActive = body.data.isActive;
    await audit(c, body.data.isActive ? "user.enable" : "user.disable", { userId: u.id, email: u.email });
  }
  if (body.data.role && body.data.role !== u.role) {
    set.role = body.data.role;
    await audit(c, "user.role", { userId: u.id, email: u.email }, { from: u.role, to: body.data.role });
  }
  await c.var.db.update(schema.users).set(set).where(eq(schema.users.id, u.id));
  // Disabling signs the user out everywhere (and ends impersonations of them).
  if (set.isActive === false || set.role) await c.var.db.delete(schema.sessions).where(eq(schema.sessions.userId, u.id));
  const [fresh] = await c.var.db.select().from(schema.users).where(eq(schema.users.id, u.id));
  return c.json({ user: { ...publicUser(fresh), isActive: fresh.isActive } });
});

/** Generates a temporary password, shown once to the admin. All of the user's sessions end. */
admin.post("/users/:id/reset-password", async (c) => {
  const u = await target(c, c.req.param("id"));
  if (!u) return c.json({ error: "User not found" }, 404);
  const temp = randomToken(12).replace(/[-_]/g, "x").slice(0, 16);
  await c.var.db.update(schema.users).set({ passwordHash: await hashPassword(temp), updatedAt: new Date() }).where(eq(schema.users.id, u.id));
  await c.var.db.delete(schema.sessions).where(eq(schema.sessions.userId, u.id));
  await audit(c, "user.reset_password", { userId: u.id, email: u.email });
  return c.json({ temporaryPassword: temp });
});

admin.post("/users/:id/impersonate", async (c) => {
  const u = await target(c, c.req.param("id"));
  if (!u) return c.json({ error: "User not found" }, 404);
  if (u.role === "admin") return c.json({ error: "Admins cannot be impersonated." }, 403);
  if (!u.isActive) return c.json({ error: "Enable the account before viewing as this user." }, 400);
  const expiresAt = await createImpersonation(c, c.var.user, u);
  await audit(c, "impersonate.start", { userId: u.id, email: u.email }, { minutes: IMPERSONATION_MINUTES, readOnly: true });
  return c.json({ ok: true, expiresAt });
});

const DeleteAccount = z.object({ email: z.string().trim().min(1).max(200) });
/** Admins may delete a non-admin user (not themselves, not another admin). Confirm by typing the email. */
admin.delete("/users/:id", async (c) => {
  const actor = c.var.user;
  const rl = await rateLimit(c.var.db, `admin:delete-user:${actor.id}`, 10, 900);
  if (!rl.ok) return c.json({ error: `Too many attempts. Try again in ${Math.ceil(rl.retryAfter / 60)} minute${rl.retryAfter > 60 ? "s" : ""}.`, code: "rate_limited" }, 429, { "retry-after": String(rl.retryAfter) });
  const u = await target(c, c.req.param("id"));
  if (!u) return c.json({ error: "User not found" }, 404);
  if (u.id === actor.id) return c.json({ error: "You cannot delete your own account from here." }, 403);
  if (u.role === "admin") return c.json({ error: "Admin accounts cannot be deleted." }, 403);
  const body = DeleteAccount.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success || body.data.email.toLowerCase() !== u.email.toLowerCase()) return c.json({ error: "Type the user's email to confirm." }, 400);
  const counts = await accountAssetCounts(c.var.db, u.id);
  await deleteUserAccount(c.env, c.var.db, u.id);
  // After the user row is gone, audit keeps the email and counts (target_user_id would be set null anyway).
  await audit(c, "user.delete", { email: u.email }, counts);
  return c.json({ ok: true, ...counts });
});

admin.get("/audit", async (c) => {
  const prefix = (c.req.query("action") ?? "").trim().slice(0, 60).replace(/[%_\\]/g, "");
  const rows = await c.var.db.select().from(schema.auditLog).where(prefix ? like(schema.auditLog.action, `${prefix}%`) : undefined)
    .orderBy(desc(schema.auditLog.createdAt)).limit(Math.min(500, Number(c.req.query("limit") ?? 200) || 200));
  return c.json({ entries: rows });
});

admin.get("/insights", async (c) => {
  const rows = await c.var.db.select({ note: schema.insightNotes, email: schema.users.email }).from(schema.insightNotes)
    .leftJoin(schema.users, eq(schema.users.id, schema.insightNotes.userId)).orderBy(desc(schema.insightNotes.createdAt)).limit(300);
  return c.json({ insights: rows.map((r) => ({ ...r.note, userEmail: r.email ?? "(deleted user)" })) });
});

/** Every user's design systems (app, ingest and MCP-made), newest first. Owners are told admins can see them. */
admin.get("/design-systems", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 100);
  const versions = c.var.db.select({ dsId: schema.designSystemVersions.designSystemId, n: count().as("n") }).from(schema.designSystemVersions).groupBy(schema.designSystemVersions.designSystemId).as("versions");
  const rows = await c.var.db.select({ id: schema.designSystems.id, name: schema.designSystems.name, description: schema.designSystems.description, visibility: schema.designSystems.visibility,
    source: schema.designSystems.source, origin: schema.designSystems.origin, vellumOwned: schema.designSystems.vellumOwned, templateSourceId: schema.designSystems.templateSourceId,
    templateUsedAt: schema.designSystems.templateUsedAt, activeVersion: schema.designSystems.activeVersion, draftVersion: schema.designSystems.draftVersion,
    tokens: schema.designSystems.tokens, updatedAt: schema.designSystems.updatedAt, createdAt: schema.designSystems.createdAt, userId: schema.designSystems.userId,
    email: schema.users.email, ownerName: schema.users.name, versionCount: versions.n })
    .from(schema.designSystems).innerJoin(schema.users, eq(schema.users.id, schema.designSystems.userId)).leftJoin(versions, eq(versions.dsId, schema.designSystems.id))
    .where(and(isNull(schema.designSystems.deletedAt), q ? or(ilike(schema.designSystems.name, `%${q}%`), ilike(schema.users.email, `%${q}%`)) : undefined))
    .orderBy(desc(schema.designSystems.updatedAt)).limit(500);
  return c.json({ designSystems: rows.map((r) => ({ ...r, versionCount: Number(r.versionCount ?? 1) })) });
});

/** "Make global": a Vellum-owned copy (owned by the acting admin), so the owner's later edits or deletion don't affect it. */
admin.post("/design-systems/:id/make-global", async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "Not found" }, 404);
  const [src] = await c.var.db.select().from(schema.designSystems).where(and(eq(schema.designSystems.id, id), isNull(schema.designSystems.deletedAt))).limit(1);
  if (!src) return c.json({ error: "Not found" }, 404);
  if (src.vellumOwned) return c.json({ error: "This is already a Vellum template." }, 400);
  const [copy] = await c.var.db.insert(schema.designSystems).values({
    userId: c.var.user.id, name: src.name.slice(0, 80), description: src.description, tokens: src.tokens, tokensVersion: src.tokensVersion, rules: src.rules,
    visibility: "global", source: src.source, origin: "app", vellumOwned: true, templateSourceId: src.id,
  }).returning();
  await recordCreate(c.var.db, copy, "template", `Copied from ${src.id}`);
  await c.var.db.update(schema.designSystems).set({ templateUsedAt: new Date() }).where(eq(schema.designSystems.id, src.id));
  await audit(c, "design_system.make_global", { userId: src.userId, id: src.id }, { name: src.name, copyId: copy.id });
  return c.json({ designSystem: copy });
});

const Visibility = z.object({ visibility: z.enum(["private", "global"]) });
admin.post("/design-systems/:id/visibility", async (c) => {
  const id = c.req.param("id");
  const body = Visibility.safeParse(await c.req.json().catch(() => ({})));
  if (!isUuid(id) || !body.success) return c.json({ error: "Invalid request" }, 400);
  const [ds] = await c.var.db.update(schema.designSystems).set({ visibility: body.data.visibility, updatedAt: new Date() }).where(and(eq(schema.designSystems.id, id), isNull(schema.designSystems.deletedAt))).returning();
  if (!ds) return c.json({ error: "Not found" }, 404);
  await audit(c, body.data.visibility === "global" ? "design_system.promote" : "design_system.demote", { userId: ds.userId, id: ds.id }, { name: ds.name });
  return c.json({ ok: true });
});

