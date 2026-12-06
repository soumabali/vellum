import { Hono, type Context } from "hono";
import { z } from "zod";
import { and, desc, eq, isNull, gt } from "drizzle-orm";
import type { AppEnv } from "../env";
import { schema } from "../db";
import { audit, rateLimit } from "../lib/security";
import { approveAuthorization, issueToken, parseAuthorize, revokeGrant, SCOPE_LABELS, SCOPES, type Scope } from "../mcp/oauth";

const isUuid = (s: string) => /^[0-9a-f-]{36}$/.test(s);
const noImpersonation = (c: Context<AppEnv>) => (c.var.impersonator ? c.json({ error: "Not available while viewing as another user. Stop impersonating first.", code: "read_only" }, 403) : null);

/** Consent screen API (used by the SPA page at /oauth/authorize). Cookie session required; never while impersonating. */
export const oauthConsent = new Hono<AppEnv>();
oauthConsent.get("/authorize", async (c) => {
  const blocked = noImpersonation(c);
  if (blocked) return blocked;
  const r = await parseAuthorize(c, c.req.query());
  if ("fatal" in r) return c.json({ error: r.fatal }, 400);
  if ("redirect" in r) return c.json({ redirect: r.redirect });
  const { client, scopes, redirectUri, resource } = r.ok;
  return c.json({
    client: { name: client.name, id: client.id, kind: client.kind, host: new URL(redirectUri).host || new URL(redirectUri).protocol },
    scopes: scopes.map((s) => ({ id: s, label: SCOPE_LABELS[s] })), resource, user: { email: c.var.user.email, name: c.var.user.name, role: c.var.user.role },
  });
});
const Decision = z.object({ params: z.record(z.string(), z.string().max(2000)), approve: z.boolean(), scopes: z.array(z.enum(SCOPES)).max(2).optional() });
oauthConsent.post("/authorize", async (c) => {
  const blocked = noImpersonation(c);
  if (blocked) return blocked;
  const body = Decision.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "Invalid request" }, 400);
  const r = await parseAuthorize(c, body.data.params);
  if ("fatal" in r) return c.json({ error: r.fatal }, 400);
  if ("redirect" in r) return c.json({ redirect: r.redirect });
  if (!body.data.approve) return c.json({ redirect: r.ok.back({ error: "access_denied", error_description: "The user declined access." }) });
  // The user may narrow what the app asked for (e.g. read-only), never widen it.
  const scopes = (body.data.scopes?.length ? body.data.scopes.filter((s) => r.ok.scopes.includes(s)) : r.ok.scopes) as Scope[];
  if (!scopes.includes("design_systems:read")) scopes.unshift("design_systems:read");
  const code = await approveAuthorization(c.var.db, c.var.user, { ...r.ok, scopes });
  await audit(c, "mcp.grant", { userId: c.var.user.id, email: c.var.user.email, id: r.ok.client.id.slice(0, 200) }, { client: r.ok.client.name, scopes });
  return c.json({ redirect: r.ok.back({ code }) });
});

/** Settings › Connected apps / MCP. */
export const mcpSettings = new Hono<AppEnv>();
mcpSettings.get("/connections", async (c) => {
  const now = new Date();
  const grants = await c.var.db.select().from(schema.mcpGrants).where(and(eq(schema.mcpGrants.userId, c.var.user.id), isNull(schema.mcpGrants.revokedAt))).orderBy(desc(schema.mcpGrants.createdAt));
  const pats = await c.var.db.select().from(schema.mcpTokens).where(and(eq(schema.mcpTokens.userId, c.var.user.id), eq(schema.mcpTokens.kind, "pat"), isNull(schema.mcpTokens.revokedAt), gt(schema.mcpTokens.expiresAt, now))).orderBy(desc(schema.mcpTokens.createdAt));
  const origin = new URL(c.req.url).origin;
  return c.json({
    mcpUrl: `${origin}/mcp`,
    scopes: SCOPES.map((s) => ({ id: s, label: SCOPE_LABELS[s] })),
    grants: grants.map((g) => ({ id: g.id, clientName: g.clientName, clientId: g.clientId.startsWith("https://") ? g.clientId : null, scopes: g.scopes, createdAt: g.createdAt, lastUsedAt: g.lastUsedAt })),
    tokens: pats.map((t) => ({ id: t.id, name: t.name, scopes: t.scopes, lastFour: t.lastFour, createdAt: t.createdAt, expiresAt: t.expiresAt, lastUsedAt: t.lastUsedAt })),
  });
});
mcpSettings.delete("/grants/:id", async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "Not found" }, 404);
  const [g] = await c.var.db.select().from(schema.mcpGrants).where(and(eq(schema.mcpGrants.id, id), eq(schema.mcpGrants.userId, c.var.user.id))).limit(1);
  if (!g) return c.json({ error: "Not found" }, 404);
  await revokeGrant(c.var.db, g.id);
  await audit(c, "mcp.grant.revoke", { userId: c.var.user.id, id: g.id }, { client: g.clientName });
  return c.json({ ok: true });
});
const NewToken = z.object({ name: z.string().trim().min(1).max(60), scopes: z.array(z.enum(SCOPES)).min(1).max(2), days: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365)]) });
mcpSettings.post("/tokens", async (c) => {
  const body = NewToken.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "Give the token a name, at least one scope and an expiry (7, 30, 90 or 365 days)." }, 400);
  const lim = await rateLimit(c.var.db, `pat-create:${c.var.user.id}`, 20, 3600);
  if (!lim.ok) return c.json({ error: "Too many tokens created, try again later." }, 429);
  const scopes = [...new Set<Scope>(["design_systems:read", ...body.data.scopes])];
  const { token, row } = await issueToken(c.var.db, "pat", c.var.user.id, { scopes, ttlSec: body.data.days * 86400, name: body.data.name });
  await audit(c, "mcp.pat.create", { userId: c.var.user.id, id: row.id }, { name: row.name, scopes, days: body.data.days });
  // The only time the token is returned; only its hash is stored.
  return c.json({ token, tokenInfo: { id: row.id, name: row.name, scopes: row.scopes, lastFour: row.lastFour, createdAt: row.createdAt, expiresAt: row.expiresAt, lastUsedAt: null } });
});
mcpSettings.delete("/tokens/:id", async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "Not found" }, 404);
  const [t] = await c.var.db.update(schema.mcpTokens).set({ revokedAt: new Date() }).where(and(eq(schema.mcpTokens.id, id), eq(schema.mcpTokens.userId, c.var.user.id), eq(schema.mcpTokens.kind, "pat"), isNull(schema.mcpTokens.revokedAt))).returning();
  if (!t) return c.json({ error: "Not found" }, 404);
  await audit(c, "mcp.pat.revoke", { userId: c.var.user.id, id: t.id }, { name: t.name });
  return c.json({ ok: true });
});
