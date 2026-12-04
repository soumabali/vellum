import type { MiddlewareHandler, Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { and, eq, gt } from "drizzle-orm";
import type { AppEnv } from "../env";
import { schema } from "../db";
import { randomToken, sha256 } from "../lib/crypto";

export const SESSION_COOKIE = "vellum_session";
const SESSION_DAYS = 30;

export async function createSession(c: Context<AppEnv>, userId: string) {
  const token = randomToken();
  const id = await sha256(token);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 864e5);
  await c.var.db.insert(schema.sessions).values({ id, userId, expiresAt, userAgent: c.req.header("user-agent")?.slice(0, 300) });
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true, sameSite: "Lax", path: "/", expires: expiresAt,
    secure: new URL(c.req.url).protocol === "https:",
  });
}

export async function destroySession(c: Context<AppEnv>) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.var.db.delete(schema.sessions).where(eq(schema.sessions.id, await sha256(token)));
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

export async function loadUser(c: Context<AppEnv>) {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const id = await sha256(token);
  const rows = await c.var.db
    .select({ user: schema.users })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.id, id), gt(schema.sessions.expiresAt, new Date())))
    .limit(1);
  const user = rows[0]?.user;
  if (!user || !user.isActive) return null;
  c.set("sessionId", id);
  return user;
}

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await loadUser(c);
  if (!user) return c.json({ error: "Not signed in" }, 401);
  c.set("user", user);
  await next();
};

/** Hook for later admin-only routes. */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.var.user?.role !== "admin") return c.json({ error: "Admins only" }, 403);
  await next();
};

/** CSRF defense for cookie auth: mutations must be JSON/multipart from our own origin. */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: "Cross-origin request blocked" }, 403);
  }
  await next();
};
