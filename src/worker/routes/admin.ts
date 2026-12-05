import { Hono } from "hono";
import { z } from "zod";
import { count, desc, eq, ilike, or, sql, isNull } from "drizzle-orm";
import type { AppEnv } from "../env";
import { schema } from "../db";
import { hashPassword, randomToken } from "../lib/crypto";
import { audit } from "../lib/security";
import { createImpersonation, requireAdmin, IMPERSONATION_MINUTES } from "../middleware/auth";
import { publicUser } from "./auth";

export const admin = new Hono<AppEnv>();
admin.use("*", requireAdmin);

const isUuid = (s: string) => /^[0-9a-f-]{36}$/i.test(s);

admin.get("/users", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 100);
  const where = q ? or(ilike(schema.users.email, `%${q}%`), ilike(schema.users.name, `%${q}%`)) : undefined;
  const decks = c.var.db.select({ userId: schema.presentations.userId, n: count().as("n") }).from(schema.presentations).where(isNull(schema.presentations.deletedAt)).groupBy(schema.presentations.userId).as("decks");
  const rows = await c.var.db.select({
    id: schema.users.id, email: schema.users.email, name: schema.users.name, role: schema.users.role, isActive: schema.users.isActive,
    createdAt: schema.users.createdAt, lastLoginAt: schema.users.lastLoginAt, decks: sql<number>`coalesce(${decks.n}, 0)::int`,
  }).from(schema.users).leftJoin(decks, eq(decks.userId, schema.users.id)).where(where).orderBy(desc(schema.users.createdAt)).limit(200);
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

admin.get("/audit", async (c) => {
  const rows = await c.var.db.select().from(schema.auditLog).orderBy(desc(schema.auditLog.createdAt)).limit(Math.min(500, Number(c.req.query("limit") ?? 200) || 200));
  return c.json({ entries: rows });
});

admin.get("/insights", async (c) => {
  const rows = await c.var.db.select({ note: schema.insightNotes, email: schema.users.email }).from(schema.insightNotes)
    .leftJoin(schema.users, eq(schema.users.id, schema.insightNotes.userId)).orderBy(desc(schema.insightNotes.createdAt)).limit(300);
  return c.json({ insights: rows.map((r) => ({ ...r.note, userEmail: r.email ?? "(deleted user)" })) });
});

/** Design systems that are global or came from an ingest (candidates for promotion). */
admin.get("/design-systems", async (c) => {
  const rows = await c.var.db.select({ id: schema.designSystems.id, name: schema.designSystems.name, description: schema.designSystems.description, visibility: schema.designSystems.visibility,
    source: schema.designSystems.source, tokens: schema.designSystems.tokens, updatedAt: schema.designSystems.updatedAt, email: schema.users.email })
    .from(schema.designSystems).innerJoin(schema.users, eq(schema.users.id, schema.designSystems.userId))
    .where(or(eq(schema.designSystems.visibility, "global"), eq(schema.designSystems.source, "ingest"))).orderBy(desc(schema.designSystems.updatedAt)).limit(300);
  return c.json({ designSystems: rows });
});

const Visibility = z.object({ visibility: z.enum(["private", "global"]) });
admin.post("/design-systems/:id/visibility", async (c) => {
  const id = c.req.param("id");
  const body = Visibility.safeParse(await c.req.json().catch(() => ({})));
  if (!isUuid(id) || !body.success) return c.json({ error: "Invalid request" }, 400);
  const [ds] = await c.var.db.update(schema.designSystems).set({ visibility: body.data.visibility, updatedAt: new Date() }).where(eq(schema.designSystems.id, id)).returning();
  if (!ds) return c.json({ error: "Not found" }, 404);
  await audit(c, body.data.visibility === "global" ? "design_system.promote" : "design_system.demote", { userId: ds.userId, id: ds.id }, { name: ds.name });
  return c.json({ ok: true });
});

