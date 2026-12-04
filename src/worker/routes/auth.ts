import { Hono } from "hono";
import { z } from "zod";
import { count, eq, sql } from "drizzle-orm";
import type { AppEnv } from "../env";
import { schema } from "../db";
import { hashPassword, verifyPassword } from "../lib/crypto";
import { createSession, destroySession, loadUser } from "../middleware/auth";

export const auth = new Hono<AppEnv>();

const publicUser = (u: typeof schema.users.$inferSelect) => ({ id: u.id, email: u.email, name: u.name, role: u.role });

auth.get("/state", async (c) => {
  const [{ n }] = await c.var.db.select({ n: count() }).from(schema.users);
  const user = await loadUser(c);
  return c.json({ user: user ? publicUser(user) : null, needsSetup: n === 0, registrationOpen: n === 0 || c.env.REGISTRATION_OPEN === "true", googleEnabled: false });
});

const Register = z.object({ email: z.string().email().max(200), name: z.string().min(1).max(100), password: z.string().min(10, "Use at least 10 characters").max(200) });

auth.post("/register", async (c) => {
  const body = Register.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: body.error.issues[0].message }, 400);
  const db = c.var.db;
  const [{ n }] = await db.select({ n: count() }).from(schema.users);
  // MVP: the first account becomes admin; after that registration is closed unless REGISTRATION_OPEN=true.
  if (n > 0 && c.env.REGISTRATION_OPEN !== "true") return c.json({ error: "Registration is closed." }, 403);
  const existing = await db.select({ id: schema.users.id }).from(schema.users).where(eq(sql`lower(${schema.users.email})`, body.data.email.toLowerCase())).limit(1);
  if (existing.length) return c.json({ error: "An account with this email already exists." }, 409);
  const [user] = await db.insert(schema.users).values({
    email: body.data.email.toLowerCase(), name: body.data.name, passwordHash: await hashPassword(body.data.password), role: n === 0 ? "admin" : "user",
  }).returning();
  await createSession(c, user.id);
  return c.json({ user: publicUser(user) });
});

const Login = z.object({ email: z.string().email(), password: z.string().min(1) });
auth.post("/login", async (c) => {
  const body = Login.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "Enter your email and password." }, 400);
  const [user] = await c.var.db.select().from(schema.users).where(eq(sql`lower(${schema.users.email})`, body.data.email.toLowerCase())).limit(1);
  const ok = user?.passwordHash ? await verifyPassword(body.data.password, user.passwordHash) : false;
  if (!user || !ok || !user.isActive) return c.json({ error: "Incorrect email or password." }, 401);
  await createSession(c, user.id);
  return c.json({ user: publicUser(user) });
});

auth.post("/logout", async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

// Google OAuth will live here: GET /google/start -> consent; GET /google/callback -> upsert oauth_accounts
// (provider="google", provider_user_id=sub), link by verified email, createSession. Not implemented in MVP.
auth.get("/google/start", (c) => c.json({ error: "Google sign-in is not enabled yet." }, 501));
