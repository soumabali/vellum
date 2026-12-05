import { Hono } from "hono";
import { z } from "zod";
import { count, eq, sql } from "drizzle-orm";
import type { AppEnv } from "../env";
import { schema } from "../db";
import { hashPassword, verifyPassword } from "../lib/crypto";
import { clearRateLimit, clientIp, pruneRateLimits, rateLimit } from "../lib/security";
import { createSession, destroySession, endImpersonation, loadUser } from "../middleware/auth";
import { deleteUploadObjects } from "../services/uploads";

export const auth = new Hono<AppEnv>();

export const THEME_PREFS = ["dark", "light", "system"] as const;
export const publicUser = (u: typeof schema.users.$inferSelect) => ({
  id: u.id, email: u.email, name: u.name, role: u.role,
  theme: (THEME_PREFS as readonly string[]).includes(u.themePref ?? "") ? u.themePref : null,
});

/** Open registration unless REGISTRATION_OPEN is explicitly "false" (kill switch). */
const registrationOpen = (env: AppEnv["Bindings"], n: number) => n === 0 || env.REGISTRATION_OPEN !== "false";

auth.get("/state", async (c) => {
  const [{ n }] = await c.var.db.select({ n: count() }).from(schema.users);
  const user = await loadUser(c);
  const imp = c.var.impersonator;
  return c.json({
    user: user ? publicUser(user) : null, needsSetup: n === 0, registrationOpen: registrationOpen(c.env, n),
    impersonation: imp && user ? { admin: publicUser(imp), expiresAt: c.var.impersonationExpiresAt } : null,
  });
});

const tooMany = (retry: number) => ({ error: `Too many attempts. Try again in ${Math.ceil(retry / 60)} minute${retry > 60 ? "s" : ""}.`, code: "rate_limited" });

const Register = z.object({ email: z.string().trim().email().max(200), name: z.string().trim().min(1).max(100), password: z.string().min(10, "Use at least 10 characters").max(200) });

auth.post("/register", async (c) => {
  const db = c.var.db;
  const ip = clientIp(c);
  const rl = await rateLimit(db, `reg:ip:${ip}`, 5, 3600);
  if (!rl.ok) return c.json(tooMany(rl.retryAfter), 429, { "retry-after": String(rl.retryAfter) });
  const body = Register.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: body.error.issues[0].message }, 400);
  const [{ n }] = await db.select({ n: count() }).from(schema.users);
  if (!registrationOpen(c.env, n)) return c.json({ error: "Registration is closed." }, 403);
  const email = body.data.email.toLowerCase();
  const existing = await db.select({ id: schema.users.id }).from(schema.users).where(eq(sql`lower(${schema.users.email})`, email)).limit(1);
  if (existing.length) return c.json({ error: "An account with this email already exists." }, 409);
  // No email verification: accounts are active immediately. The very first account is the admin.
  const [user] = await db.insert(schema.users).values({
    email, name: body.data.name, passwordHash: await hashPassword(body.data.password), role: n === 0 ? "admin" : "user", lastLoginAt: new Date(),
  }).returning();
  await createSession(c, user.id);
  return c.json({ user: publicUser(user) });
});

const Login = z.object({ email: z.string().trim().email(), password: z.string().min(1).max(200) });
auth.post("/login", async (c) => {
  const db = c.var.db;
  const body = Login.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "Enter your email and password." }, 400);
  const email = body.data.email.toLowerCase();
  const ip = clientIp(c);
  // Per account+IP (stops guessing one password) and per IP (stops spraying many accounts).
  const [a, b] = [await rateLimit(db, `login:${ip}:${email}`, 8, 900), await rateLimit(db, `login:ip:${ip}`, 40, 900)];
  if (!a.ok || !b.ok) return c.json(tooMany(Math.max(a.ok ? 0 : a.retryAfter, b.ok ? 0 : b.retryAfter)), 429);
  c.executionCtx.waitUntil(pruneRateLimits(db).catch(() => {}));
  const [user] = await db.select().from(schema.users).where(eq(sql`lower(${schema.users.email})`, email)).limit(1);
  const ok = user?.passwordHash ? await verifyPassword(body.data.password, user.passwordHash) : false;
  if (!user || !ok) return c.json({ error: "Incorrect email or password." }, 401);
  if (!user.isActive) return c.json({ error: "This account is disabled. Contact the administrator." }, 403);
  await clearRateLimit(db, `login:${ip}:${email}`);
  await db.update(schema.users).set({ lastLoginAt: new Date() }).where(eq(schema.users.id, user.id));
  await createSession(c, user.id);
  return c.json({ user: publicUser(user) });
});

auth.post("/logout", async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

auth.post("/stop-impersonating", async (c) => {
  const user = await loadUser(c);
  const admin = c.var.impersonator;
  await endImpersonation(c);
  if (admin && user) {
    await c.var.db.insert(schema.auditLog).values({ actorId: admin.id, actorEmail: admin.email, action: "impersonate.stop", targetUserId: user.id, targetEmail: user.email, ip: clientIp(c) });
  }
  return c.json({ ok: true });
});

const DeleteAccount = z.object({ password: z.string().min(1).max(200) });
/** Self-service account deletion (password re-check). Admins cannot delete themselves here. */
auth.post("/delete-account", async (c) => {
  const user = await loadUser(c);
  if (!user) return c.json({ error: "Not signed in" }, 401);
  if (c.var.impersonator) return c.json({ error: "Read-only while impersonating.", code: "read_only" }, 403);
  if (user.role === "admin") return c.json({ error: "Admin accounts cannot be deleted from here." }, 403);
  const body = DeleteAccount.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success || !user.passwordHash || !(await verifyPassword(body.data.password, user.passwordHash))) return c.json({ error: "Incorrect password." }, 401);
  const rows = await c.var.db.select({ key: schema.presentations.publishedKey }).from(schema.presentations).where(eq(schema.presentations.userId, user.id));
  for (const r of rows) if (r.key) await c.env.BUCKET.delete(r.key);
  // Uploaded HTML (original + served copy + assets) goes too; insight notes stay (design patterns only, no user link).
  const ups = await c.var.db.select().from(schema.uploads).where(eq(schema.uploads.userId, user.id));
  for (const u of ups) await deleteUploadObjects(c.env, c.var.db, u);
  await c.var.db.insert(schema.auditLog).values({ actorId: null, actorEmail: user.email, action: "user.self_delete", targetEmail: user.email, ip: clientIp(c) });
  await c.var.db.delete(schema.users).where(eq(schema.users.id, user.id)); // cascades sessions, decks, settings
  await destroySession(c);
  return c.json({ ok: true });
});
