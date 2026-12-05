import type { MiddlewareHandler, Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { and, eq, gt, isNull, isNotNull } from "drizzle-orm";
import type { AppEnv } from "../env";
import type { Db } from "../db";
import { schema } from "../db";
import type { User } from "../db/schema";
import { randomToken, sha256 } from "../lib/crypto";

export const SESSION_COOKIE = "vellum_session";
/** Impersonation runs in its own cookie so stopping it returns the admin to their own session. */
export const IMP_COOKIE = "vellum_imp";
const SESSION_DAYS = 30;
export const IMPERSONATION_MINUTES = 30;

const secure = (c: Context<AppEnv>) => new URL(c.req.url).protocol === "https:";

export async function createSession(c: Context<AppEnv>, userId: string) {
  const token = randomToken();
  const id = await sha256(token);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 864e5);
  await c.var.db.insert(schema.sessions).values({ id, userId, expiresAt, userAgent: c.req.header("user-agent")?.slice(0, 300) });
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: "Lax", path: "/", expires: expiresAt, secure: secure(c) });
}

export async function createImpersonation(c: Context<AppEnv>, admin: User, target: User) {
  const token = randomToken();
  const id = await sha256(token);
  const expiresAt = new Date(Date.now() + IMPERSONATION_MINUTES * 60_000);
  await c.var.db.insert(schema.sessions).values({ id, userId: target.id, impersonatorId: admin.id, readOnly: true, expiresAt, userAgent: c.req.header("user-agent")?.slice(0, 300) });
  setCookie(c, IMP_COOKIE, token, { httpOnly: true, sameSite: "Strict", path: "/", expires: expiresAt, secure: secure(c) });
  return expiresAt;
}

export async function endImpersonation(c: Context<AppEnv>) {
  const token = getCookie(c, IMP_COOKIE);
  if (token) await c.var.db.delete(schema.sessions).where(eq(schema.sessions.id, await sha256(token)));
  deleteCookie(c, IMP_COOKIE, { path: "/" });
}

export async function destroySession(c: Context<AppEnv>) {
  await endImpersonation(c);
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.var.db.delete(schema.sessions).where(eq(schema.sessions.id, await sha256(token)));
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

async function sessionUser(db: Db, token: string, impersonation: boolean) {
  const id = await sha256(token);
  const rows = await db
    .select({ user: schema.users, session: schema.sessions })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.id, id), gt(schema.sessions.expiresAt, new Date()), impersonation ? isNotNull(schema.sessions.impersonatorId) : isNull(schema.sessions.impersonatorId)))
    .limit(1);
  const r = rows[0];
  if (!r || !r.user.isActive) return null;
  return { id, user: r.user, session: r.session };
}

/** Reads the cookies and fills c.var.user / impersonator. Impersonation needs a valid admin session too. */
export async function loadUser(c: Context<AppEnv>) {
  c.set("impersonator", null);
  c.set("impersonationExpiresAt", null);
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const own = await sessionUser(c.var.db, token, false);
  if (!own) return null;
  const impToken = getCookie(c, IMP_COOKIE);
  if (impToken && own.user.role === "admin") {
    const imp = await sessionUser(c.var.db, impToken, true);
    if (imp && imp.session.impersonatorId === own.user.id && imp.user.role !== "admin") {
      c.set("sessionId", imp.id);
      c.set("impersonator", own.user);
      c.set("impersonationExpiresAt", imp.session.expiresAt);
      return imp.user;
    }
  }
  c.set("sessionId", own.id);
  return own.user;
}

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await loadUser(c);
  if (!user) return c.json({ error: "Not signed in" }, 401);
  c.set("user", user);
  await next();
};

/** Impersonation is strictly read-only: block every mutation except leaving. */
export const readOnlyGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.var.impersonator && !["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const p = c.req.path;
    // Previews are rendered with POST but change nothing.
    const allowed = p.endsWith("/auth/stop-impersonating") || p.endsWith("/auth/logout") || p.endsWith("/design-systems/preview");
    if (!allowed) return c.json({ error: `Read-only: you are viewing as ${c.var.user.email}. Stop impersonating to make changes.`, code: "read_only" }, 403);
  }
  await next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.var.user?.role !== "admin" || c.var.impersonator) return c.json({ error: "Admins only" }, 403);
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
