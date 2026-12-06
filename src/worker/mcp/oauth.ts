import { Hono, type Context } from "hono";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { AppEnv } from "../env";
import type { Db } from "../db";
import { schema } from "../db";
import type { User } from "../db/schema";
import { randomToken, sha256 } from "../lib/crypto";
import { clientIp, rateLimit, safeEqual } from "../lib/security";
import { inlinableRemoteUrl } from "../services/export";

/**
 * OAuth 2.1 authorization server for the MCP endpoint (authorization code + PKCE S256 only, public clients).
 * Clients register via Dynamic Client Registration or identify with a Client ID Metadata Document (https URL).
 * Every token is an opaque random string; only its sha256 is stored.
 */
export const SCOPES = ["design_systems:read", "design_systems:write"] as const;
export type Scope = (typeof SCOPES)[number];
export const SCOPE_LABELS: Record<Scope, string> = {
  "design_systems:read": "Read your design systems and Vellum's design guidelines, and create preview links",
  "design_systems:write": "Create design systems and save new draft versions of them",
};
export const ACCESS_TTL = 3600;
export const REFRESH_TTL = 30 * 86400;
const CODE_TTL = 600;
const CIMD_CACHE_MS = 24 * 3600_000;

export const issuer = (c: Context<AppEnv>) => new URL(c.req.url).origin;
export const resourceUrl = (c: Context<AppEnv>) => `${issuer(c)}/mcp`;
export const prmUrl = (c: Context<AppEnv>) => `${issuer(c)}/.well-known/oauth-protected-resource/mcp`;

export function parseScopes(raw: string | undefined | null, fallback: readonly Scope[] = SCOPES): Scope[] | null {
  if (!raw || !raw.trim()) return [...fallback];
  const parts = [...new Set(raw.trim().split(/\s+/))];
  const known = parts.filter((p): p is Scope => (SCOPES as readonly string[]).includes(p));
  // Unknown scopes (e.g. "openid", "offline_access") are ignored rather than failing the flow.
  return known.length ? known : parts.some((p) => p === "offline_access" || p === "openid") ? [...fallback] : null;
}

const normResource = (r: string) => r.replace(/\/+$/, "");
export function checkResource(c: Context<AppEnv>, r: string | undefined | null) {
  if (!r) return resourceUrl(c);
  const n = normResource(r);
  return n === resourceUrl(c) || n === issuer(c) ? resourceUrl(c) : null;
}

const isLoopback = (u: URL) => u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
/** https anywhere, http on loopback (RFC 8252), or a reverse-domain private-use scheme (e.g. cursor://). */
export function validRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > 500) return false;
  try {
    const u = new URL(raw);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    if (isLoopback(u)) return true;
    return /^[a-z][a-z0-9+-]*\.[a-z0-9.+-]+:$/.test(u.protocol);
  } catch { return false; }
}
export function redirectMatches(registered: string[], asked: string) {
  if (registered.includes(asked)) return true;
  try {
    const a = new URL(asked);
    if (!isLoopback(a)) return false;
    return registered.some((r) => { const u = new URL(r); return isLoopback(u) && u.hostname === a.hostname && u.pathname === a.pathname && u.search === a.search; });
  } catch { return false; }
}

export type Client = typeof schema.oauthClients.$inferSelect;
/** Looks up a registered client, or fetches (and caches) a Client ID Metadata Document. */
export async function getClient(db: Db, clientId: string | undefined | null): Promise<Client | null> {
  if (!clientId || clientId.length > 500) return null;
  const [row] = await db.select().from(schema.oauthClients).where(eq(schema.oauthClients.id, clientId)).limit(1);
  if (!clientId.startsWith("https://")) return row ?? null;
  if (row && row.fetchedAt && Date.now() - row.fetchedAt.getTime() < CIMD_CACHE_MS) return row;
  const url = inlinableRemoteUrl(clientId);
  if (!url || url.pathname === "/") return row ?? null;
  try {
    const res = await fetch(url.toString(), { redirect: "manual", signal: AbortSignal.timeout(5000), headers: { accept: "application/json", "user-agent": "Vellum-MCP/1.0 (OAuth client metadata fetch)" } });
    if (!res.ok) { console.warn("CIMD fetch failed:", url.hostname, res.status); return row ?? null; }
    const text = await res.text();
    if (text.length > 16_384) return row ?? null;
    const doc = JSON.parse(text) as Record<string, unknown>;
    const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter(validRedirectUri).slice(0, 20) : [];
    if (doc.client_id !== clientId || !uris.length) return row ?? null;
    // We only support public clients (PKCE, no client authentication). ChatGPT's document prefers private_key_jwt but
    // lists "none" in token_endpoint_auth_methods_supported, so accept a document that allows "none" either way.
    const methods = Array.isArray(doc.token_endpoint_auth_methods_supported) ? doc.token_endpoint_auth_methods_supported : [];
    if (doc.token_endpoint_auth_method && doc.token_endpoint_auth_method !== "none" && !methods.includes("none")) return row ?? null;
    const name = typeof doc.client_name === "string" ? doc.client_name.slice(0, 80) : url.hostname;
    const meta = { client_uri: typeof doc.client_uri === "string" ? doc.client_uri.slice(0, 300) : undefined, logo_uri: undefined };
    const [saved] = await db.insert(schema.oauthClients).values({ id: clientId, kind: "cimd", name, redirectUris: uris, metadata: meta, fetchedAt: new Date() })
      .onConflictDoUpdate({ target: schema.oauthClients.id, set: { name, redirectUris: uris, metadata: meta, fetchedAt: new Date() } }).returning();
    return saved;
  } catch (e) { console.warn("CIMD fetch error:", url.hostname, (e as Error).message); return row ?? null; }
}

export async function issueToken(db: Db, kind: "access" | "refresh" | "pat", userId: string, opts: { grantId?: string | null; scopes: string[]; ttlSec: number; name?: string }) {
  const prefix = { access: "vlm_at_", refresh: "vlm_rt_", pat: "vlm_pat_" }[kind];
  const token = prefix + randomToken(32);
  const [row] = await db.insert(schema.mcpTokens).values({
    tokenHash: await sha256(token), kind, userId, grantId: opts.grantId ?? null, name: (opts.name ?? "").slice(0, 80), scopes: opts.scopes,
    lastFour: token.slice(-4), expiresAt: new Date(Date.now() + opts.ttlSec * 1000),
  }).returning();
  return { token, row };
}

export async function revokeGrant(db: Db, grantId: string) {
  const now = new Date();
  await db.update(schema.mcpGrants).set({ revokedAt: now }).where(and(eq(schema.mcpGrants.id, grantId), isNull(schema.mcpGrants.revokedAt)));
  await db.update(schema.mcpTokens).set({ revokedAt: now }).where(and(eq(schema.mcpTokens.grantId, grantId), isNull(schema.mcpTokens.revokedAt)));
}

export type BearerAuth = { user: User; token: typeof schema.mcpTokens.$inferSelect; grant: typeof schema.mcpGrants.$inferSelect | null; scopes: Scope[]; clientName: string };
/** Resolves an MCP bearer token (OAuth access token or PAT). Refresh tokens are never accepted here. */
export async function authenticateBearer(db: Db, header: string | undefined): Promise<BearerAuth | null> {
  const m = /^Bearer\s+(vlm_(?:at|pat)_[A-Za-z0-9_-]{20,80})$/.exec(header ?? "");
  if (!m) return null;
  const rows = await db.select({ token: schema.mcpTokens, user: schema.users, grant: schema.mcpGrants }).from(schema.mcpTokens)
    .innerJoin(schema.users, eq(schema.users.id, schema.mcpTokens.userId))
    .leftJoin(schema.mcpGrants, eq(schema.mcpGrants.id, schema.mcpTokens.grantId))
    .where(and(eq(schema.mcpTokens.tokenHash, await sha256(m[1])), isNull(schema.mcpTokens.revokedAt), gt(schema.mcpTokens.expiresAt, new Date()))).limit(1);
  const r = rows[0];
  if (!r || !r.user.isActive || (r.token.kind !== "access" && r.token.kind !== "pat")) return null;
  if (r.token.kind === "access" && (!r.grant || r.grant.revokedAt)) return null;
  const now = Date.now();
  if (!r.token.lastUsedAt || now - r.token.lastUsedAt.getTime() > 60_000) {
    await db.update(schema.mcpTokens).set({ lastUsedAt: new Date() }).where(eq(schema.mcpTokens.id, r.token.id));
    if (r.grant) await db.update(schema.mcpGrants).set({ lastUsedAt: new Date() }).where(eq(schema.mcpGrants.id, r.grant.id));
  }
  const scopes = (r.token.scopes as string[]).filter((s): s is Scope => (SCOPES as readonly string[]).includes(s));
  return { user: r.user, token: r.token, grant: r.grant, scopes, clientName: r.grant?.clientName || r.token.name || "Personal access token" };
}

// ---------------- HTTP endpoints ----------------
export const oauth = new Hono<AppEnv>();
const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version", "access-control-max-age": "86400" };
oauth.use("*", async (c, next) => {
  if (c.req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  await next();
  for (const [k, v] of Object.entries(cors)) c.res.headers.set(k, v);
  c.res.headers.set("cache-control", "no-store");
});

const prm = (c: Context<AppEnv>) => c.json({
  resource: resourceUrl(c), authorization_servers: [issuer(c)], scopes_supported: [...SCOPES], bearer_methods_supported: ["header"],
  resource_name: "Vellum design systems", resource_documentation: `${issuer(c)}/settings/mcp`,
});
oauth.get("/.well-known/oauth-protected-resource", prm);
oauth.get("/.well-known/oauth-protected-resource/mcp", prm);

const asMeta = (c: Context<AppEnv>) => {
  const iss = issuer(c);
  return c.json({
    issuer: iss, authorization_endpoint: `${iss}/oauth/authorize`, token_endpoint: `${iss}/oauth/token`, registration_endpoint: `${iss}/oauth/register`,
    revocation_endpoint: `${iss}/oauth/revoke`, scopes_supported: [...SCOPES], response_types_supported: ["code"], response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"], revocation_endpoint_auth_methods_supported: ["none"],
    // Client ID Metadata Documents are accepted when a client sends one, but not advertised: ChatGPT's document sits behind
    // bot protection that refuses Worker fetches (403), and an advertised CIMD makes ChatGPT skip DCR. DCR always works.
    client_id_metadata_document_supported: false, authorization_response_iss_parameter_supported: true,
    service_documentation: `${iss}/settings/mcp`,
  });
};
oauth.get("/.well-known/oauth-authorization-server", asMeta);
oauth.get("/.well-known/oauth-authorization-server/mcp", asMeta);
oauth.get("/.well-known/openid-configuration", asMeta);

const err = (c: Context<AppEnv>, error: string, description: string, status: 400 | 401 | 429 = 400) => c.json({ error, error_description: description }, status);
async function formOrJson(c: Context<AppEnv>): Promise<Record<string, string>> {
  const type = c.req.header("content-type") ?? "";
  const text = await c.req.text();
  if (text.length > 16_384) return {};
  if (type.includes("application/json")) {
    try { const o = JSON.parse(text); return typeof o === "object" && o ? o : {}; } catch { return {}; }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

oauth.post("/oauth/register", async (c) => {
  const limit = await rateLimit(c.var.db, `oauth-reg:${clientIp(c)}`, 20, 3600);
  if (!limit.ok) return err(c, "too_many_requests", "Too many registrations, try again later.", 429);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return err(c, "invalid_client_metadata", "JSON body required.");
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(validRedirectUri)) return err(c, "invalid_redirect_uri", "redirect_uris must be 1-10 https, loopback http, or private-use scheme URIs.");
  // Every client is registered as a public client (PKCE, no secret); per RFC 7591 the server may replace requested
  // metadata, and the response tells the client to use token_endpoint_auth_method=none. Unsupported grant types are dropped.
  const grants = Array.isArray(body.grant_types) ? body.grant_types : ["authorization_code"];
  if (!grants.includes("authorization_code")) return err(c, "invalid_client_metadata", "grant_types must include authorization_code.");
  const name = typeof body.client_name === "string" && body.client_name.trim() ? body.client_name.trim().slice(0, 80) : "MCP client";
  const id = `vlm_client_${randomToken(16)}`;
  await c.var.db.insert(schema.oauthClients).values({ id, kind: "dcr", name, redirectUris: uris as string[], metadata: { client_uri: typeof body.client_uri === "string" ? body.client_uri.slice(0, 300) : undefined } });
  return c.json({
    client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none",
  }, 201);
});

/** Validates an authorization request. Returns either a fatal error (bad client/redirect: never redirect) or the parsed request. */
export async function parseAuthorize(c: Context<AppEnv>, q: Record<string, string | undefined>) {
  const client = await getClient(c.var.db, q.client_id);
  if (!client) return { fatal: "Unknown application (client_id). Ask the app to register again." } as const;
  const redirectUri = q.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : "");
  if (!redirectUri || !redirectMatches(client.redirectUris, redirectUri)) return { fatal: "This redirect address is not registered for the application." } as const;
  const back = (params: Record<string, string>) => {
    const u = new URL(redirectUri);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    if (q.state) u.searchParams.set("state", q.state);
    u.searchParams.set("iss", issuer(c));
    return u.toString();
  };
  const fail = (error: string, description: string) => ({ redirect: back({ error, error_description: description }) }) as const;
  if (q.response_type !== "code") return fail("unsupported_response_type", "Only response_type=code is supported.");
  if (!q.code_challenge || q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge)) return fail("invalid_request", "PKCE with code_challenge_method=S256 is required.");
  const scopes = parseScopes(q.scope);
  if (!scopes) return fail("invalid_scope", `Supported scopes: ${SCOPES.join(" ")}`);
  const resource = checkResource(c, q.resource);
  if (!resource) return fail("invalid_target", "Unknown resource.");
  return { ok: { client, redirectUri, scopes, resource, codeChallenge: q.code_challenge, state: q.state ?? "", back } } as const;
}

/** Called by the consent API after the signed-in user approves. */
export async function approveAuthorization(db: Db, user: User, a: { client: Client; redirectUri: string; scopes: Scope[]; resource: string; codeChallenge: string }) {
  const [existing] = await db.select().from(schema.mcpGrants).where(and(eq(schema.mcpGrants.userId, user.id), eq(schema.mcpGrants.clientId, a.client.id), isNull(schema.mcpGrants.revokedAt))).limit(1);
  if (existing) await db.update(schema.mcpGrants).set({ scopes: a.scopes, resource: a.resource, clientName: a.client.name }).where(eq(schema.mcpGrants.id, existing.id));
  else await db.insert(schema.mcpGrants).values({ userId: user.id, clientId: a.client.id, clientName: a.client.name, scopes: a.scopes, resource: a.resource });
  const code = `vlm_ac_${randomToken(32)}`;
  await db.insert(schema.oauthCodes).values({ codeHash: await sha256(code), clientId: a.client.id, userId: user.id, redirectUri: a.redirectUri, codeChallenge: a.codeChallenge, scopes: a.scopes, resource: a.resource, expiresAt: new Date(Date.now() + CODE_TTL * 1000) });
  return code;
}

const b64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function s256(verifier: string) { return b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))); }

async function tokenPair(db: Db, grant: typeof schema.mcpGrants.$inferSelect, scopes: string[]) {
  const access = await issueToken(db, "access", grant.userId, { grantId: grant.id, scopes, ttlSec: ACCESS_TTL });
  const refresh = await issueToken(db, "refresh", grant.userId, { grantId: grant.id, scopes, ttlSec: REFRESH_TTL });
  return { access_token: access.token, token_type: "Bearer", expires_in: ACCESS_TTL, refresh_token: refresh.token, scope: scopes.join(" ") };
}

oauth.post("/oauth/token", async (c) => {
  const limit = await rateLimit(c.var.db, `oauth-token:${clientIp(c)}`, 60, 60);
  if (!limit.ok) return err(c, "too_many_requests", "Too many token requests.", 429);
  const p = await formOrJson(c);
  const db = c.var.db;
  if (p.grant_type === "authorization_code") {
    if (!p.code || !p.code_verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(p.code_verifier)) return err(c, "invalid_request", "code and a valid code_verifier are required.");
    const hash = await sha256(p.code);
    const [code] = await db.select().from(schema.oauthCodes).where(eq(schema.oauthCodes.codeHash, hash)).limit(1);
    if (!code) return err(c, "invalid_grant", "Unknown authorization code.");
    const [grant] = await db.select().from(schema.mcpGrants).where(and(eq(schema.mcpGrants.userId, code.userId), eq(schema.mcpGrants.clientId, code.clientId), isNull(schema.mcpGrants.revokedAt))).limit(1);
    const claimed = await db.update(schema.oauthCodes).set({ usedAt: new Date() }).where(and(eq(schema.oauthCodes.codeHash, hash), isNull(schema.oauthCodes.usedAt))).returning();
    if (!claimed.length) {
      if (grant) await revokeGrant(db, grant.id); // code replay: kill everything issued from it
      return err(c, "invalid_grant", "Authorization code already used.");
    }
    if (code.expiresAt.getTime() < Date.now()) return err(c, "invalid_grant", "Authorization code expired.");
    if (p.client_id && p.client_id !== code.clientId) return err(c, "invalid_grant", "Code was issued to another client.");
    if (p.redirect_uri && p.redirect_uri !== code.redirectUri) return err(c, "invalid_grant", "redirect_uri does not match.");
    if (!safeEqual(await s256(p.code_verifier), code.codeChallenge)) return err(c, "invalid_grant", "PKCE verification failed.");
    if (p.resource && checkResource(c, p.resource) !== code.resource) return err(c, "invalid_target", "resource does not match the authorization request.");
    const [user] = await db.select().from(schema.users).where(eq(schema.users.id, code.userId)).limit(1);
    if (!user?.isActive || !grant) return err(c, "invalid_grant", "Access was revoked.");
    return c.json(await tokenPair(db, grant, code.scopes));
  }
  if (p.grant_type === "refresh_token") {
    if (!p.refresh_token) return err(c, "invalid_request", "refresh_token is required.");
    const rows = await db.select({ token: schema.mcpTokens, grant: schema.mcpGrants, user: schema.users }).from(schema.mcpTokens)
      .innerJoin(schema.mcpGrants, eq(schema.mcpGrants.id, schema.mcpTokens.grantId)).innerJoin(schema.users, eq(schema.users.id, schema.mcpTokens.userId))
      .where(and(eq(schema.mcpTokens.tokenHash, await sha256(p.refresh_token)), eq(schema.mcpTokens.kind, "refresh"))).limit(1);
    const r = rows[0];
    if (!r || r.grant.revokedAt || !r.user.isActive || r.token.expiresAt.getTime() < Date.now()) return err(c, "invalid_grant", "Refresh token is invalid or expired.");
    if (r.token.revokedAt) { await revokeGrant(db, r.grant.id); return err(c, "invalid_grant", "Refresh token was already used; access revoked for safety."); }
    if (p.client_id && p.client_id !== r.grant.clientId) return err(c, "invalid_grant", "Token was issued to another client.");
    if (p.resource && checkResource(c, p.resource) !== r.grant.resource) return err(c, "invalid_target", "resource does not match.");
    let scopes = r.token.scopes as string[];
    if (p.scope) { const asked = parseScopes(p.scope, scopes as Scope[]) ?? []; scopes = asked.filter((s) => scopes.includes(s)); if (!scopes.length) return err(c, "invalid_scope", "Requested scope exceeds the grant."); }
    await db.update(schema.mcpTokens).set({ revokedAt: new Date() }).where(eq(schema.mcpTokens.id, r.token.id));
    return c.json(await tokenPair(db, r.grant, scopes));
  }
  return err(c, "unsupported_grant_type", "Use authorization_code or refresh_token.");
});

oauth.post("/oauth/revoke", async (c) => {
  const p = await formOrJson(c);
  if (p.token) {
    const [t] = await c.var.db.select().from(schema.mcpTokens).where(eq(schema.mcpTokens.tokenHash, await sha256(p.token))).limit(1);
    if (t && t.kind === "refresh" && t.grantId) await revokeGrant(c.var.db, t.grantId);
    else if (t && t.kind !== "pat") await c.var.db.update(schema.mcpTokens).set({ revokedAt: new Date() }).where(eq(schema.mcpTokens.id, t.id));
  }
  return c.body(null, 200);
});
